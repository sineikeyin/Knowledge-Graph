using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("智能地质导向知识图谱平台")]
[assembly: System.Reflection.AssemblyVersion("0.11.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("0.11.0.0")]

internal static class Launcher
{
    internal const string Title = "智能地质导向知识图谱平台";
    internal static string DataDirectory;
    internal static string Url;
    internal static string Token;
    private static Process backend;
    private static StreamWriter log;
    private static readonly object logLock = new object();

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool noBrowser = Array.IndexOf(args, "--no-browser") >= 0;
        bool stopOnly = Array.IndexOf(args, "--stop") >= 0;
        DataDirectory = Environment.GetEnvironmentVariable("GEOKG_DATA_DIR");
        if (String.IsNullOrWhiteSpace(DataDirectory))
            DataDirectory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GeoKGPlatform");
        DataDirectory = Path.GetFullPath(DataDirectory);
        string identity;
        using (SHA256 hash = SHA256.Create())
            identity = BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(DataDirectory.ToUpperInvariant()))).Replace("-", "").Substring(0, 24);
        string prefix = "Local\\GeoKGPlatform-" + identity;
        using (Mutex instance = new Mutex(false, prefix))
        {
            if (stopOnly)
            {
                try { using (EventWaitHandle signal = EventWaitHandle.OpenExisting(prefix + "-stop")) signal.Set(); }
                catch (WaitHandleCannotBeOpenedException) { }
                return 0;
            }
            bool ownsMutex;
            try { ownsMutex = instance.WaitOne(0); }
            catch (AbandonedMutexException) { ownsMutex = true; }
            if (!ownsMutex)
            {
                try { using (EventWaitHandle signal = EventWaitHandle.OpenExisting(prefix + "-show")) signal.Set(); }
                catch (WaitHandleCannotBeOpenedException) { }
                return 0;
            }
            try
            {
                Directory.CreateDirectory(DataDirectory);
                string logPath = Path.Combine(DataDirectory, "launcher.log");
                if (File.Exists(logPath) && new FileInfo(logPath).Length > 2 * 1024 * 1024)
                {
                    File.Copy(logPath, logPath + ".previous", true);
                    File.Delete(logPath);
                }
                log = new StreamWriter(logPath, true, new UTF8Encoding(false));
                log.AutoFlush = true;
                using (EventWaitHandle show = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + "-show"))
                using (EventWaitHandle stop = new EventWaitHandle(false, EventResetMode.AutoReset, prefix + "-stop"))
                using (StatusWindow window = new StatusWindow(noBrowser))
                {
                    window.Shown += async delegate
                    {
                        try
                        {
                            await System.Threading.Tasks.Task.Run((Action)StartBackend);
                            window.Ready();
                            if (!noBrowser) OpenBrowser();
                        }
                        catch (Exception error)
                        {
                            WriteLog(error.ToString());
                            window.Failed(error.Message);
                        }
                    };
                    RegisteredWaitHandle showWait = ThreadPool.RegisterWaitForSingleObject(show, delegate
                    {
                        if (window.IsHandleCreated && !window.IsDisposed) window.BeginInvoke((Action)delegate
                        {
                            window.Show(); window.WindowState = FormWindowState.Normal; window.Activate();
                            if (!noBrowser && Url != null) OpenBrowser();
                        });
                    }, null, Timeout.Infinite, false);
                    RegisteredWaitHandle stopWait = ThreadPool.RegisterWaitForSingleObject(stop, delegate
                    {
                        if (window.IsHandleCreated && !window.IsDisposed) window.BeginInvoke((Action)delegate { window.Close(); });
                    }, null, Timeout.Infinite, false);
                    try { Application.Run(window); }
                    finally { showWait.Unregister(null); stopWait.Unregister(null); }
                }
                return 0;
            }
            catch (Exception error)
            {
                WriteLog(error.ToString());
                if (!noBrowser) MessageBox.Show(error.Message, Title + "：启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            finally
            {
                StopBackend();
                if (log != null) { log.Dispose(); log = null; }
                instance.ReleaseMutex();
            }
        }
    }

    internal static void WriteLog(string message)
    {
        lock (logLock) { if (log != null) log.WriteLine(DateTime.Now.ToString("s") + " " + message); }
    }

    private static void StartBackend()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(root, "runtime", "node.exe");
        string app = Path.Combine(root, "app");
        string entry = Path.Combine(app, "desktop-server.mjs");
        if (!File.Exists(node) || !File.Exists(entry)) throw new FileNotFoundException("软件包文件不完整，请先完整解压软件包，再双击启动程序。");
        byte[] random = new byte[32];
        using (RandomNumberGenerator rng = RandomNumberGenerator.Create()) rng.GetBytes(random);
        Token = BitConverter.ToString(random).Replace("-", "");
        ProcessStartInfo start = new ProcessStartInfo(node, "\"" + entry + "\"");
        start.WorkingDirectory = app;
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;
        start.StandardOutputEncoding = Encoding.UTF8;
        start.StandardErrorEncoding = Encoding.UTF8;
        start.EnvironmentVariables.Remove("NODE_OPTIONS");
        start.EnvironmentVariables.Remove("NODE_PATH");
        start.EnvironmentVariables["GEOKG_DATA_DIR"] = DataDirectory;
        start.EnvironmentVariables["GEOKG_CONTROL_TOKEN"] = Token;
        start.EnvironmentVariables["GEOKG_PARENT_PID"] = Process.GetCurrentProcess().Id.ToString();
        backend = new Process(); backend.StartInfo = start;
        backend.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) WriteLog(e.Data); };
        backend.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { if (e.Data != null) WriteLog(e.Data); };
        backend.Start(); backend.BeginOutputReadLine(); backend.BeginErrorReadLine();
        string stateFile = Path.Combine(DataDirectory, "desktop-instance.json");
        for (int attempt = 0; attempt < 300; attempt++)
        {
            if (backend.HasExited) throw new Exception("服务启动失败。请查看数据文件夹中的 launcher.log。");
            if (File.Exists(stateFile))
            {
                try
                {
                    var state = new JavaScriptSerializer().Deserialize<System.Collections.Generic.Dictionary<string, object>>(File.ReadAllText(stateFile, Encoding.UTF8));
                    if ((string)state["token"] == Token)
                    {
                        string candidate = (string)state["url"];
                        if (Request(candidate + "/__desktop/health", "GET") == "geokg-desktop-ready") { Url = candidate; return; }
                    }
                }
                catch (Exception error) { if (attempt == 299) WriteLog(error.Message); }
            }
            Thread.Sleep(100);
        }
        throw new Exception("服务启动超时。请查看数据文件夹中的 launcher.log 后重试。");
    }

    private static string Request(string url, string method)
    {
        HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
        request.Proxy = null; request.Method = method; request.Timeout = 3000;
        request.Headers["X-Desktop-Token"] = Token;
        if (method == "POST") request.ContentLength = 0;
        using (WebResponse response = request.GetResponse())
        using (StreamReader reader = new StreamReader(response.GetResponseStream())) return reader.ReadToEnd();
    }

    internal static void OpenBrowser()
    {
        if (Url == null) return;
        try { Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true }); }
        catch (Exception error) { MessageBox.Show("请在浏览器中打开：\n" + Url + "\n\n" + error.Message, Title); }
    }

    private static void StopBackend()
    {
        if (backend == null) return;
        try
        {
            if (!backend.HasExited)
            {
                if (Url != null) { try { Request(Url + "/__desktop/shutdown", "POST"); } catch { } }
                if (!backend.WaitForExit(12000)) { backend.Kill(); backend.WaitForExit(3000); }
            }
            backend.WaitForExit();
        }
        catch (Exception error) { WriteLog(error.Message); }
        finally { backend.Dispose(); backend = null; }
    }
}

internal sealed class StatusWindow : Form
{
    private readonly Label status;
    private readonly Button open;
    private readonly NotifyIcon tray;
    private readonly bool silent;
    internal StatusWindow(bool noBrowser)
    {
        silent = noBrowser;
        Text = Launcher.Title; ClientSize = new Size(520, 245);
        Font = new Font("Microsoft YaHei UI", 10F);
        FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen; Icon = SystemIcons.Application;
        AutoScaleMode = AutoScaleMode.Dpi;
        Label title = new Label { Text = Launcher.Title, AutoSize = false, Bounds = new Rectangle(24, 22, 475, 32), Font = new Font(Font, FontStyle.Bold) };
        status = new Label { Text = "正在启动，请稍候…", Bounds = new Rectangle(24, 68, 475, 65) };
        Label hint = new Label { Text = "关闭此窗口将退出程序；最小化后可从托盘重新打开。", Bounds = new Rectangle(24, 137, 475, 30), ForeColor = Color.DimGray };
        open = new Button { Text = "打开平台", Bounds = new Rectangle(24, 184, 140, 36), Enabled = false };
        Button data = new Button { Text = "数据文件夹", Bounds = new Rectangle(184, 184, 140, 36) };
        Button exit = new Button { Text = "退出程序", Bounds = new Rectangle(344, 184, 140, 36) };
        open.Click += delegate { Launcher.OpenBrowser(); };
        data.Click += delegate { Process.Start(new ProcessStartInfo(Launcher.DataDirectory) { UseShellExecute = true }); };
        exit.Click += delegate { Close(); };
        Controls.AddRange(new Control[] { title, status, hint, open, data, exit });
        ContextMenuStrip menu = new ContextMenuStrip();
        menu.Items.Add("打开平台", null, delegate { Launcher.OpenBrowser(); });
        menu.Items.Add("显示启动窗口", null, delegate { Show(); WindowState = FormWindowState.Normal; Activate(); });
        menu.Items.Add("退出程序", null, delegate { Close(); });
        tray = new NotifyIcon { Icon = SystemIcons.Application, Text = "知识图谱平台", ContextMenuStrip = menu, Visible = !silent };
        tray.DoubleClick += delegate { Show(); WindowState = FormWindowState.Normal; Activate(); };
        Resize += delegate { if (WindowState == FormWindowState.Minimized) Hide(); };
        FormClosed += delegate { tray.Visible = false; tray.Dispose(); menu.Dispose(); };
        if (silent) { ShowInTaskbar = false; Opacity = 0; }
    }
    internal void Ready() { status.Text = "平台已启动：" + Launcher.Url + "\n点击“打开平台”即可使用。"; open.Enabled = true; }
    internal void Failed(string message) { status.Text = "启动失败：" + message; }
}
