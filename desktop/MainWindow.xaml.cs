using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using Microsoft.Web.WebView2.Core;

namespace NoriAI;

// shortcut: launches local Node.js backend (src/server.js) on 127.0.0.1:0 so UI, SQLite, and llama-server logic stay single-source;
// bundle portable node.exe beside NoriAI.exe only if distributing to PCs without Node.js 24 installed.
public partial class MainWindow : Window
{
    private const int DwmwaUseImmersiveDarkMode = 20;

    private readonly ChildProcessJob _job = new();
    private Process? _serverProcess;
    private string _appRoot = string.Empty;

    public MainWindow()
    {
        InitializeComponent();
        Loaded += OnLoaded;
        Closed += OnClosed;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        ApplyNativeTheme(true);
        try
        {
            _appRoot = ResolveAppRoot();
            int port = await StartBackendServerAsync(_appRoot);

            string userDataDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "NoriAI",
                "WebView2");
            Directory.CreateDirectory(userDataDir);

            var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
            await WebView.EnsureCoreWebView2Async(env);

            var settings = WebView.CoreWebView2.Settings;
            settings.AreDefaultContextMenusEnabled = true;
            settings.IsStatusBarEnabled = false;
            settings.IsZoomControlEnabled = true;
            settings.AreDevToolsEnabled = false;

            WebView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
            WebView.CoreWebView2.NewWindowRequested += (_, args) =>
            {
                if (!string.IsNullOrWhiteSpace(args.Uri) &&
                    (args.Uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                     args.Uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase)))
                {
                    args.Handled = true;
                    Process.Start(new ProcessStartInfo(args.Uri) { UseShellExecute = true });
                }
            };
            WebView.CoreWebView2.NavigationCompleted += (_, args) =>
            {
                if (args.IsSuccess)
                {
                    WebView.Visibility = Visibility.Visible;
                    StatusOverlay.Visibility = Visibility.Collapsed;
                }
                else
                {
                    ShowFatalError($"Antarmuka gagal dimuat (kode: {args.WebErrorStatus}).");
                }
            };

            WebView.CoreWebView2.Navigate($"http://127.0.0.1:{port}/");
        }
        catch (Exception ex)
        {
            ShowFatalError(ex.Message);
        }
    }

    private string ResolveAppRoot()
    {
        var candidates = new List<string>
        {
            AppContext.BaseDirectory,
            Environment.CurrentDirectory
        };

        string? cursor = AppContext.BaseDirectory;
        for (int i = 0; i < 4 && !string.IsNullOrEmpty(cursor); i++)
        {
            cursor = Directory.GetParent(cursor)?.FullName;
            if (!string.IsNullOrEmpty(cursor)) candidates.Add(cursor);
        }

        foreach (string dir in candidates)
        {
            if (File.Exists(Path.Combine(dir, "src", "server.js")))
            {
                return dir;
            }
        }

        throw new FileNotFoundException(
            $"Berkas src/server.js tidak ditemukan di sekitar {AppContext.BaseDirectory}. Jalankan NoriAI.exe dari folder C:\\Nori AI.");
    }

    private static string ResolveNodeBinary()
    {
        string fnmNode = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "fnm", "aliases", "default", "node.exe");
        if (File.Exists(fnmNode)) return fnmNode;

        string programFilesNode = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
            "nodejs", "node.exe");
        if (File.Exists(programFilesNode)) return programFilesNode;

        return "node.exe";
    }

    private async Task<int> StartBackendServerAsync(string appRoot)
    {
        var tcs = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
        var stderrLines = new List<string>();

        var psi = new ProcessStartInfo
        {
            FileName = ResolveNodeBinary(),
            Arguments = "src/server.js",
            WorkingDirectory = appRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true
        };
        psi.Environment["PORT"] = "0";
        psi.Environment["NORI_AI_DESKTOP"] = "1";

        var proc = new Process { StartInfo = psi, EnableRaisingEvents = true };
        proc.OutputDataReceived += (_, args) =>
        {
            if (args.Data is null) return;
            if (args.Data.StartsWith("READY_PORT:", StringComparison.Ordinal) &&
                int.TryParse(args.Data["READY_PORT:".Length..].Trim(), out int port))
            {
                tcs.TrySetResult(port);
            }
        };
        proc.ErrorDataReceived += (_, args) =>
        {
            if (!string.IsNullOrWhiteSpace(args.Data))
            {
                lock (stderrLines) stderrLines.Add(args.Data);
            }
        };
        proc.Exited += (_, _) =>
        {
            string err;
            lock (stderrLines) err = string.Join(Environment.NewLine, stderrLines);
            tcs.TrySetException(new InvalidOperationException(
                string.IsNullOrWhiteSpace(err)
                    ? "Mesin backend Node.js berhenti sebelum siap."
                    : $"Mesin backend gagal berjalan: {err}"));
        };

        if (!proc.Start())
        {
            throw new InvalidOperationException("Gagal memulai proses Node.js lokal.");
        }

        _serverProcess = proc;
        _job.AddProcess(proc);
        proc.BeginOutputReadLine();
        proc.BeginErrorReadLine();

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        using var reg = cts.Token.Register(() =>
            tcs.TrySetException(new TimeoutException("Server lokal tidak merespons dalam 12 detik.")));

        return await tcs.Task;
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            using var doc = JsonDocument.Parse(e.WebMessageAsJson);
            if (!doc.RootElement.TryGetProperty("type", out var typeProp)) return;
            if (typeProp.GetString() == "theme" && doc.RootElement.TryGetProperty("theme", out var themeProp))
            {
                bool isDark = string.Equals(themeProp.GetString(), "dark", StringComparison.OrdinalIgnoreCase);
                Dispatcher.Invoke(() => ApplyNativeTheme(isDark));
            }
        }
        catch
        {
            // Ignore malformed host messages without disrupting the UI.
        }
    }

    private void ApplyNativeTheme(bool isDark)
    {
        IntPtr hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd != IntPtr.Zero)
        {
            int useDark = isDark ? 1 : 0;
            DwmSetWindowAttribute(hwnd, DwmwaUseImmersiveDarkMode, ref useDark, sizeof(int));
        }

        var bg = (Color)ColorConverter.ConvertFromString(isDark ? "#161719" : "#F6F5F0");
        Background = new SolidColorBrush(bg);
    }

    private void ShowFatalError(string message)
    {
        StatusOverlay.Visibility = Visibility.Visible;
        WebView.Visibility = Visibility.Collapsed;
        StatusTitle.Text = "Nori AI Gagal Dimulai";
        StatusDetail.Text = message;
        CloseOnErrorButton.Visibility = Visibility.Visible;
    }

    private void OnCloseClicked(object sender, RoutedEventArgs e) => Close();

    private void OnClosed(object? sender, EventArgs e)
    {
        try
        {
            if (_serverProcess is { HasExited: false })
            {
                _serverProcess.Kill(entireProcessTree: true);
            }
        }
        catch
        {
            // Job object disposal below guarantees child process tree cleanup.
        }
        finally
        {
            _serverProcess?.Dispose();
            _job.Dispose();
        }
    }

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
}
