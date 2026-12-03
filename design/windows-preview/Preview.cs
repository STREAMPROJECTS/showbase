using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class Preview : Form
{
    const string Domain = "preview.showbase.invalid";
    readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();

    Preview()
    {
        Text = "Showbase Host · Дизайн-прототип";
        AutoScaleMode = AutoScaleMode.Dpi;
        MinimumSize = new Size(820, 510);
        ClientSize = new Size(1240, 720);
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(17,17,19);
        web.DefaultBackgroundColor = BackColor;
        Controls.Add(web);
        menu.Items.Add("Открыть библиотеку", null, (s,e) => RestoreWindow());
        menu.Items.Add("Выход", null, (s,e) => Close());
        tray.Icon = Icon;
        tray.Text = Text;
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += (s,e) => RestoreWindow();
        Resize += (s,e) => { if (WindowState == FormWindowState.Minimized) { tray.Visible = true; Hide(); } };
        Shown += LoadLocalUI;
    }

    void RestoreWindow()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
        tray.Visible = false;
    }

    static bool LocalResource(string address)
    {
        Uri uri;
        return Uri.TryCreate(address, UriKind.Absolute, out uri) && uri.Scheme == "https" &&
            uri.Host == Domain && uri.IsDefaultPort && uri.UserInfo.Length == 0;
    }

    async void LoadLocalUI(object sender, EventArgs args)
    {
        try
        {
            string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Showbase", "CompactDesignPreview", "WebView2");
            var env = await CoreWebView2Environment.CreateAsync(null, profile);
            await web.EnsureCoreWebView2Async(env);
            var core = web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.SetVirtualHostNameToFolderMapping(Domain, Path.Combine(AppContext.BaseDirectory, "ui"),
                CoreWebView2HostResourceAccessKind.Deny);
            core.NavigationStarting += (s,e) => {
                if (!LocalResource(e.Uri)) { e.Cancel = true; return; }
                var page = new Uri(e.Uri).AbsolutePath;
                e.Cancel = page != "/index.html" && page != "/states.html";
            };
            core.FrameNavigationStarting += (s,e) => e.Cancel = true;
            core.NewWindowRequested += (s,e) => e.Handled = true;
            core.PermissionRequested += (s,e) => e.State = CoreWebView2PermissionState.Deny;
            core.DownloadStarting += (s,e) => e.Cancel = true;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (s,e) => {
                if (!LocalResource(e.Request.Uri) || e.Request.Method != "GET")
                    e.Response = env.CreateWebResourceResponse(null, 403, "Forbidden", "");
            };
            core.Navigate("https://" + Domain + "/index.html#client");
        }
        catch (Exception)
        {
            Controls.Add(new Label { Text = "Не удалось открыть библиотеку. Проверьте установку Microsoft Edge WebView2 Runtime и перезапустите приложение.",
                Dock = DockStyle.Top, Height = 64, ForeColor = Color.White, Padding = new Padding(12) });
            web.Visible = false;
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { tray.Dispose(); menu.Dispose(); }
        base.Dispose(disposing);
    }

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new Preview());
    }
}
