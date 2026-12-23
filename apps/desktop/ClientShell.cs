using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

namespace Showbase
{
    // The library, store, lobby and social screens are packaged local files rendered in WebView2.
    // The page has no network access of its own: every privileged action is a named request to this
    // bridge, which reuses the native Host checks, cookies, dialogs and the supervisor process.
    sealed class ShellRefusal : Exception
    {
        public ShellRefusal(string message) : base(message) { }
    }

    partial class HostWindow
    {
        const string ShellHost = "client.showbase.invalid";
        const string ShellOrigin = "https://" + ShellHost;
        const string Releases = "https://github.com/STREAMPROJECTS/showbase/releases";
        static readonly HashSet<string> BrokerCommands = new HashSet<string>
        {
            "select", "install", "remove", "start", "stop", "public-pilot", "guests", "listed",
            "link", "kick", "check", "room-password", "original-lotomal", "clear-rooms", "report"
        };
        static readonly HashSet<string> PlatformReads = new HashSet<string> { "/api/social", "/api/session", "/api/profile-stats" };
        static readonly HashSet<string> PlatformWrites = new HashSet<string> { "/api/friends", "/api/squads", "/api/profile", "/api/avatar", "/api/profile-view" };
        WebView2 shell;
        bool shellReady;
        Splash splash;
        CoreWebView2Environment shellEnvironment;
        bool shellDeveloper;
        readonly Dictionary<string, RoomWindow> roomWindows = new Dictionary<string, RoomWindow>();
        string avatar = "";
        // The Twitch picture itself, shown as one of the avatar choices even when another one is chosen.
        string twitchPicture = "";
        Dictionary<string, object> profileStyle = new Dictionary<string, object>();
        Updates.Manifest pendingUpdate;
        readonly List<Control> classicControls = new List<Control>();

        static string ShellFolder
        {
            get { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "client"); }
        }

        bool ShellAvailable()
        {
            if (Environment.GetEnvironmentVariable("SHOWBASE_CLASSIC_UI") == "1")
                return false;
            if (!File.Exists(Path.Combine(ShellFolder, "index.html")))
                return false;
            try
            {
                return !String.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString());
            }
            catch
            {
                // WebView2 Runtime is missing or the loader cannot start: keep the native screens.
                return false;
            }
        }

        void CreateShell()
        {
            foreach (Control control in Controls)
            {
                classicControls.Add(control);
                control.Visible = false;
            }
            var area = Screen.FromControl(this).WorkingArea;
            ClientSize = new Size(Math.Min(D(1360), area.Width - D(22)), Math.Min(D(840), area.Height - D(44)));
            MinimumSize = new Size(Math.Min(D(1000), area.Width), Math.Min(D(620), area.Height));
            shell = new WebView2
            {
                Dock = DockStyle.Fill,
                DefaultBackgroundColor = Color.FromArgb(8, 8, 8),
                AccessibleName = "Showbase"
            };
            Controls.Add(shell);
            shell.BringToFront();
            // The browser needs seconds for its first picture, on a slow computer ten and more: until then a word, not a black window.
            splash = new Splash { Dock = DockStyle.Fill };
            Controls.Add(splash);
            splash.BringToFront();
        }

        async void StartShell()
        {
            if (shell == null)
                return;
            FollowAutostart();
            try
            {
                bool developer = Environment.GetEnvironmentVariable("SHOWBASE_CLIENT_DEVTOOLS") == "1" && !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SHOWBASE_PROFILE"));
                if (!developer)
                {
                    // Inherited WebView2 flags could open a debugging port or swap the browser; only a developer profile may use them.
                    Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", null);
                    Environment.SetEnvironmentVariable("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", null);
                }
                var options = new CoreWebView2EnvironmentOptions();
                int debugPort;
                // The automated client check asks for a debugging port here; port 0 lets the browser pick one and name it in DevToolsActivePort.
                if (developer && Int32.TryParse(Environment.GetEnvironmentVariable("SHOWBASE_CLIENT_DEBUG_PORT"), out debugPort) && debugPort >= 0 && debugPort <= 65535)
                    options.AdditionalBrowserArguments = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + debugPort
                        // The check films nobody: the browser itself draws the picture. The real camera stays off.
                        + (Environment.GetEnvironmentVariable("SHOWBASE_CLIENT_TEST_CAMERA") == "1" ? " --use-fake-device-for-media-stream" : "");
                var environment = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Profile.Root, "client-webview"), options);
                await shell.EnsureCoreWebView2Async(environment);
                shellEnvironment = environment;
                shellDeveloper = developer;
                var core = shell.CoreWebView2;
                var settings = core.Settings;
                settings.AreDevToolsEnabled = developer;
                settings.AreDefaultContextMenusEnabled = developer;
                settings.AreBrowserAcceleratorKeysEnabled = developer;
                settings.AreHostObjectsAllowed = false;
                settings.IsStatusBarEnabled = false;
                settings.IsZoomControlEnabled = false;
                settings.IsPasswordAutosaveEnabled = false;
                settings.IsGeneralAutofillEnabled = false;
                settings.IsWebMessageEnabled = true;
                core.SetVirtualHostNameToFolderMapping(ShellHost, ShellFolder, CoreWebView2HostResourceAccessKind.Deny);
                core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
                {
                    if (InShell(e.Uri))
                        return;
                    e.Cancel = true;
                    External(e.Uri);
                };
                core.FrameNavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) { e.Cancel = true; };
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
                {
                    e.Handled = true;
                    External(e.Uri);
                };
                core.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e) { e.State = CoreWebView2PermissionState.Deny; };
                core.DownloadStarting += delegate(object sender, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; };
                core.WebMessageReceived += ShellMessage;
                core.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs e)
                {
                    if (closing)
                        return;
                    shellReady = false;
                    if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited)
                        LeaveShell("Интерфейс клиента перезапущен в упрощённом режиме.");
                    else
                        core.Reload();
                };
                core.Navigate(ShellOrigin + "/index.html");
            }
            catch
            {
                LeaveShell("Не удалось открыть интерфейс клиента. Включён упрощённый режим.");
            }
        }

        /// <summary>The first picture is there: the curtain goes up.</summary>
        void Raise()
        {
            if (splash == null)
                return;
            var curtain = splash;
            splash = null;
            Controls.Remove(curtain);
            curtain.Dispose();
        }

        void LeaveShell(string message)
        {
            if (shell == null || closing)
                return;
            var view = shell;
            shell = null;
            shellReady = false;
            Raise();
            Controls.Remove(view);
            view.Dispose();
            foreach (var control in classicControls)
                control.Visible = true;
            notice = message;
            Render();
        }

        // Screens of a room on this computer open in a Showbase window; everything else keeps the system browser.
        void OpenRoomScreen(string url)
        {
            Uri uri;
            // Room screens of this Host and of its internet lobby open in client windows; anything else goes to the browser.
            if (shell == null || shellEnvironment == null || !Uri.TryCreate(url, UriKind.Absolute, out uri) ||
                !(uri.Scheme == Uri.UriSchemeHttp && uri.Host == "127.0.0.1" ||
                  uri.GetLeftPart(UriPartial.Authority) == PublicSite && uri.AbsolutePath.StartsWith("/lotomal/", StringComparison.Ordinal)))
            {
                Open(url);
                return;
            }
            string key = uri.GetLeftPart(UriPartial.Path) + uri.Query;
            RoomWindow existing;
            if (roomWindows.TryGetValue(key, out existing) && !existing.IsDisposed)
            {
                if (existing.WindowState == FormWindowState.Minimized)
                    existing.WindowState = FormWindowState.Normal;
                existing.Renew(uri);
                existing.Activate();
                return;
            }
            var window = new RoomWindow(shellEnvironment, uri, RoomTitle(uri), Icon, shellDeveloper, OpenRoomScreen);
            roomWindows[key] = window;
            window.FormClosed += delegate
            {
                RoomWindow current;
                if (roomWindows.TryGetValue(key, out current) && current == window)
                    roomWindows.Remove(key);
            };
            window.Show();
        }

        static string RoomTitle(Uri uri)
        {
            var role = Regex.Match(uri.Query, @"[?&]role=([a-z0-9_]+)").Groups[1].Value;
            string label = role == "owner" ? "Экран ведущего" : role == "admin" || role == "operator" ? "Панель оператора" : role == "overlay" ? "Сцена OBS" : role == "appearance" ? "Темы игры" : "Экран игрока";
            return label + " · Showbase";
        }

        void CloseRoomWindows()
        {
            foreach (var window in new List<RoomWindow>(roomWindows.Values))
                if (!window.IsDisposed)
                    window.Close();
            roomWindows.Clear();
        }

        static bool InShell(string uri)
        {
            return uri != null && uri.StartsWith(ShellOrigin + "/", StringComparison.Ordinal);
        }

        void External(string uri)
        {
            try
            {
                Open(uri);
            }
            catch
            {
            }
        }

        void ShellMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (closing || shell == null || !InShell(e.Source))
                return;
            Dictionary<string, object> message;
            try
            {
                message = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson);
            }
            catch
            {
                return;
            }
            if (message == null || !message.ContainsKey("id") || !(message["id"] is int))
                return;
            object raw;
            message.TryGetValue("args", out raw);
            Answer((int)message["id"], FieldValue(message, "op"), raw as Dictionary<string, object> ?? new Dictionary<string, object>());
        }

        async void Answer(int id, string op, Dictionary<string, object> args)
        {
            object data = null;
            string error = null;
            try
            {
                data = await Perform(op, args);
            }
            catch (ShellRefusal refusal)
            {
                error = refusal.Message;
            }
            catch (OperationCanceledException)
            {
                error = "Действие отменено.";
            }
            catch (InvalidOperationException)
            {
                error = "Платформа недоступна.";
            }
            catch
            {
                error = "Не удалось выполнить действие.";
            }
            if (shell == null || shell.CoreWebView2 == null || closing)
                return;
            var reply = new Dictionary<string, object> { { "id", id }, { "ok", error == null } };
            if (error == null)
                reply["data"] = data;
            else
                reply["error"] = error;
            shell.CoreWebView2.PostWebMessageAsJson(json.Serialize(reply));
        }

        void PushState()
        {
            if (!shellReady || shell == null || shell.CoreWebView2 == null || closing)
                return;
            shell.CoreWebView2.PostWebMessageAsJson(json.Serialize(new Dictionary<string, object> { { "push", "state" }, { "data", Model() } }));
            // A notice is a one-time event in the client; the next identical message must show again.
            notice = "";
        }

        static string ArgText(Dictionary<string, object> args, string key, int max)
        {
            object value;
            if (!args.TryGetValue(key, out value) || !(value is string) || ((string)value).Length > max)
                throw new ShellRefusal("Некорректный запрос.");
            return (string)value;
        }

        static bool ArgBool(Dictionary<string, object> args, string key)
        {
            object value;
            if (!args.TryGetValue(key, out value) || !(value is bool))
                throw new ShellRefusal("Некорректный запрос.");
            return (bool)value;
        }

        void RequireRuntime()
        {
            if (broker == null || !acknowledged || broker.HasExited)
                throw new ShellRefusal("Программа ещё не готова или перестала отвечать. Закройте и снова откройте Showbase Host.");
            if (busy)
                throw new ShellRefusal("Подождите завершения предыдущего действия.");
        }

        async Task<object> Perform(string op, Dictionary<string, object> args)
        {
            switch (op)
            {
                case "hello":
                    shellReady = true;
                    Raise();
                    return Model();
                case "broker":
                    Broker(args);
                    return null;
                case "pick-package":
                    RequireRuntime();
                    using (var picker = new OpenFileDialog { Filter = "Пакет Showbase (*.showbase)|*.showbase", CheckFileExists = true })
                        if (picker.ShowDialog(this) == DialogResult.OK)
                        {
                            Send(new { cmd = "install", value = picker.FileName });
                            return true;
                        }
                    return false;
                case "pick-storage":
                    RequireRuntime();
                    using (var dialog = new FolderBrowserDialog { Description = "Родительская папка для ShowbaseData. Старые данные остаются в прежней папке." })
                        if (dialog.ShowDialog(this) == DialogResult.OK)
                        {
                            Send(new { cmd = "storage", value = dialog.SelectedPath });
                            return true;
                        }
                    return false;
                case "export-results":
                    RequireRuntime();
                    using (var save = new SaveFileDialog { Filter = "Таблица для Excel (*.csv)|*.csv|Данные для программ (*.jsonl)|*.jsonl", DefaultExt = "csv", AddExtension = true, FileName = "Showbase-results-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") })
                        if (save.ShowDialog(this) == DialogResult.OK)
                        {
                            Send(new { cmd = "export-results", value = save.FileName });
                            return true;
                        }
                    return false;
                case "login":
                    await TwitchLogin();
                    return accountId.Length != 0;
                case "cancel-login":
                    CancelAttempt();
                    notice = "Вход отменён.";
                    Render();
                    return null;
                case "logout":
                    await SignOut();
                    return null;
                case "discovery":
                    return await SetDiscovery(ArgBool(args, "enabled"));
                case "device":
                    if (accountId.Length == 0)
                        throw new ShellRefusal("Войдите в аккаунт Showbase.");
                    await DeviceAccess(ArgBool(args, "revoke"));
                    return null;
                case "acquire":
                    if (accountId.Length == 0)
                        throw new ShellRefusal("Войдите в аккаунт Showbase.");
                    await Acquire(ArgText(args, "gameId", 80));
                    return null;
                case "platform":
                    return await PlatformCall(args);
                case "lobbies":
                    return await PublicLobbies();
                case "streams":
                    LoadStreams();
                    return null;
                case "join":
                    {
                        var code = ArgText(args, "code", 8).ToUpperInvariant();
                        if (!Regex.IsMatch(code, @"\A[0-9A-F]{8}\z"))
                            throw new ShellRefusal("Введите код лобби из восьми символов.");
                        // The site's start page sends a room code to its game's own page.
                        Open(new Uri(discoveryOrigin, "/?room=" + code).AbsoluteUri);
                        return null;
                    }
                case "open":
                    try
                    {
                        Open(ArgText(args, "url", 2048));
                    }
                    catch (ShellRefusal)
                    {
                        throw;
                    }
                    catch
                    {
                        throw new ShellRefusal("Эту ссылку нельзя открыть из клиента.");
                    }
                    return null;
                case "site":
                    {
                        var path = ArgText(args, "path", 60);
                        // A fixed page, or anyone's public profile by the account id (open without signing in).
                        if (!new HashSet<string> { "/", "/#profile", "/#catalog", "/#lobbies", "/#streams", "/#download" }.Contains(path)
                            && !Regex.IsMatch(path, @"\A/#user/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\z"))
                            throw new ShellRefusal("Некорректный адрес.");
                        Open(new Uri(new Uri(PublicSite), path).AbsoluteUri);
                        return null;
                    }
                case "releases":
                    Process.Start(new ProcessStartInfo(Releases) { UseShellExecute = true });
                    return null;
                case "copy":
                    {
                        var text = ArgText(args, "text", 4096);
                        if (text.Length == 0)
                            throw new ShellRefusal("Нечего копировать.");
                        Clipboard.SetText(text);
                        return null;
                    }
                case "autostart":
                    SetAutostart(ArgBool(args, "enabled"));
                    Render();
                    return null;
                case "update-check":
                    return await CheckUpdate();
                case "update-install":
                    await InstallUpdate();
                    return null;
                default:
                    throw new ShellRefusal("Неизвестное действие.");
            }
        }

        void Broker(Dictionary<string, object> args)
        {
            var cmd = ArgText(args, "cmd", 40);
            if (!BrokerCommands.Contains(cmd))
                throw new ShellRefusal("Неизвестная команда Host.");
            RequireRuntime();
            var command = new Dictionary<string, object> { { "cmd", cmd } };
            switch (cmd)
            {
                case "select":
                case "kick":
                    command["value"] = ArgText(args, "value", 120);
                    break;
                case "room-password":
                    command["value"] = ArgText(args, "value", 60);
                    break;
                case "public-pilot":
                    {
                        var enabled = ArgBool(args, "value");
                        if (!enabled)
                            Presence(false);
                        CancelAttempt();
                        command["value"] = enabled;
                        break;
                    }
                case "guests":
                case "listed":
                    command["value"] = ArgBool(args, "value");
                    break;
                case "start":
                    {
                        // An internet lobby is registered to the signed-in organizer; without an account it stays on this computer.
                        var where = ArgText(args, "value", 10);
                        if (where != "public" && where != "local")
                            throw new ShellRefusal("Некорректный режим лобби.");
                        if (where == "public" && accountId.Length == 0)
                            throw new ShellRefusal("Войдите через Twitch, чтобы игроки могли зайти по ссылке.");
                        deviceAttempt = "";
                        deviceFailures = 0;
                        deviceRetryAt = DateTime.MinValue;
                        command["value"] = where;
                        if (args.ContainsKey("rehearsal") && ArgBool(args, "rehearsal"))
                            command["rehearsal"] = true;
                        // The game shows the organizer under the name and picture of the signed-in Twitch account.
                        if (accountId.Length != 0 && displayName.Length != 0)
                            command["host"] = new Dictionary<string, object> { { "name", displayName }, { "avatar", avatar ?? "" } };
                        break;
                    }
                case "link":
                case "original-lotomal":
                    command["role"] = ArgText(args, "role", 40);
                    command["open"] = ArgBool(args, "open");
                    break;
                case "install":
                    // Catalogue modules re-verify their bundled package; external files go through pick-package.
                    break;
            }
            Send(command);
        }

        async Task<object> PlatformCall(Dictionary<string, object> args)
        {
            var method = ArgText(args, "method", 4);
            var path = ArgText(args, "path", 40);
            if (accountId.Length == 0)
                throw new ShellRefusal("Войдите в аккаунт Showbase.");
            if (!(method == "GET" && PlatformReads.Contains(path)) && !(method == "POST" && PlatformWrites.Contains(path)))
                throw new ShellRefusal("Некорректный запрос к платформе.");
            var target = web;
            int epoch = originGeneration;
            if (target != sessionOrigin)
                throw new OperationCanceledException();
            RequirePlatform(target);
            object body;
            args.TryGetValue("body", out body);
            using (var response = method == "GET" ? await http.GetAsync(new Uri(target, path)) : await Post(path, body ?? new Dictionary<string, object>()))
            {
                if (epoch != originGeneration || closing)
                    throw new OperationCanceledException();
                var raw = await response.Content.ReadAsStringAsync();
                object parsed = null;
                try
                {
                    parsed = raw.Length == 0 ? null : json.DeserializeObject(raw);
                }
                catch
                {
                }
                if ((path == "/api/profile" || path == "/api/avatar") && response.IsSuccessStatusCode)
                    await RefreshSession();
                return new Dictionary<string, object> { { "status", (int)response.StatusCode }, { "body", parsed } };
            }
        }

        async Task RefreshSession()
        {
            int epoch = originGeneration;
            using (var response = await http.GetAsync(new Uri(web, "/api/session")))
            {
                response.EnsureSuccessStatusCode();
                if (epoch == originGeneration && !closing)
                    await ReadSession(response);
            }
            Render();
        }

        async Task<object> PublicLobbies()
        {
            var origin = discoveryOrigin;
            RequirePlatform(origin);
            var raw = await images.GetStringAsync(new Uri(origin, "/api/lobbies"));
            var result = json.Deserialize<Dictionary<string, object>>(raw);
            var rows = new List<Dictionary<string, object>>();
            object list;
            if (result != null && result.TryGetValue("lobbies", out list) && list is System.Collections.IEnumerable)
                foreach (var entry in (System.Collections.IEnumerable)list)
                {
                    var row = entry as Dictionary<string, object>;
                    if (row == null || rows.Count == 200 || !Regex.IsMatch(FieldValue(row, "code"), @"\A[0-9A-F]{8}\z"))
                        continue;
                    rows.Add(new Dictionary<string, object>
                    {
                        { "code", FieldValue(row, "code") },
                        { "gameId", FieldValue(row, "gameId") },
                        { "title", FieldValue(row, "title") }
                    });
                }
            return rows;
        }

        async Task SignOut()
        {
            if (loggingOut)
                return;
            try
            {
                loggingOut = true;
                Render();
                CancelAttempt();
                await EndPresenceBeforeLogout();
                using (var response = await Post("/api/logout", new { }))
                    response.EnsureSuccessStatusCode();
                accountId = "";
                PersistSession();
                cloudAccount = false;
                ResetClient(web);
                restoreStarted = true;
                entitlements.Clear();
                displayName = "";
                notice = "Вы вышли.";
            }
            catch
            {
                notice = "Платформа недоступна.";
            }
            finally
            {
                loggingOut = false;
                Render();
            }
        }

        async Task<bool> SetDiscovery(bool enabled)
        {
            try
            {
                if (!enabled)
                    Presence(false);
                using (var response = await Post("/api/discovery", new { enabled = enabled }))
                {
                    response.EnsureSuccessStatusCode();
                    var result = json.Deserialize<Dictionary<string, object>>(await response.Content.ReadAsStringAsync());
                    discovery = FieldValue(result, "enabled") == "True";
                }
                Presence(true);
                return true;
            }
            catch
            {
                notice = "Не удалось сохранить видимость канала.";
                return false;
            }
            finally
            {
                Render();
            }
        }

        async Task DeviceAccess(bool revoke)
        {
            try
            {
                if (!await RegisterDevice(Value("code"), Value("pairingId"), revoke))
                {
                    notice = "Достигнут лимит устройств. Отзовите ненужное устройство в профиле сайта.";
                    return;
                }
                notice = revoke ? "Доступ отозван." : "Устройство привязано. Host подключается.";
            }
            catch
            {
                notice = "Не удалось изменить доступ. Проверьте аккаунт и соединение.";
            }
            finally
            {
                Render();
            }
        }

        // Each internet lobby has its own device key. A lobby is registered to the organizer when it starts
        // and released when it stops; registrations left by a lobby that ended without that are released
        // when the account reaches its limit.
        string deviceAttempt = "", deviceCode = "", devicePairing = "";
        // A registration that failed is tried again by itself, later each time (5 s up to a minute), while the
        // lobby runs: a network error or a full device list (freed on the site) no longer leaves it offline.
        DateTime deviceRetryAt = DateTime.MinValue;
        int deviceFailures;

        async Task<bool> RegisterDevice(string code, string pairing, bool revoke)
        {
            for (int attempt = 0; ; attempt++)
            {
                using (var response = await Post("/api/device", new { code = code, device = pairing, revoke = revoke }))
                {
                    if (revoke || response.StatusCode != HttpStatusCode.Conflict)
                    {
                        response.EnsureSuccessStatusCode();
                        return true;
                    }
                }
                if (attempt == 1 || !await ReleaseIdleDevices(pairing))
                    return false;
            }
        }

        async Task<bool> ReleaseIdleDevices(string keep)
        {
            var target = web;
            RequirePlatform(target);
            Dictionary<string, object> list;
            using (var response = await http.GetAsync(new Uri(target, "/api/devices")))
            {
                if (!response.IsSuccessStatusCode)
                    return false;
                list = json.Deserialize<Dictionary<string, object>>(await response.Content.ReadAsStringAsync());
            }
            object rows;
            bool released = false;
            if (list == null || !list.TryGetValue("devices", out rows) || !(rows is System.Collections.IEnumerable))
                return false;
            foreach (var entry in (System.Collections.IEnumerable)rows)
            {
                var row = entry as Dictionary<string, object>;
                var device = row == null ? "" : FieldValue(row, "device");
                if (device == keep || UnsentDevices().Contains(device) || FieldValue(row, "active") == "True" || !Regex.IsMatch(device, @"\A[a-f0-9]{64}\z"))
                    continue;
                using (var response = await Post("/api/devices", new { device = device }))
                    released |= response.IsSuccessStatusCode;
            }
            return released;
        }

        async void EnableDiscovery()
        {
            await SetDiscovery(true);
        }

        List<string> UnsentDevices()
        {
            var list = new List<string>();
            object rows;
            if (state != null && state.TryGetValue("unsentDevices", out rows) && rows is System.Collections.IEnumerable)
                foreach (var row in (System.Collections.IEnumerable)rows)
                    list.Add(Convert.ToString(row));
            return list;
        }

        async void AutoDevice()
        {
            bool running = Flag("running") && Flag("publicPilot");
            // A rehearsal opens for a phone by its link, but the organizer's stream is not announced.
            bool onAir = running && !Flag("rehearsal");
            if (onAir != presenceLive)
                Presence(onAir);
            string code = Value("code"), pairing = Value("pairingId");
            // The site counts a round only while the lobby's registration stands.
            if (!running && deviceCode.Length != 0 && !UnsentDevices().Contains(devicePairing))
            {
                string oldCode = deviceCode, oldPairing = devicePairing;
                deviceCode = devicePairing = deviceAttempt = "";
                try
                {
                    await RegisterDevice(oldCode, oldPairing, true);
                }
                catch
                {
                }
                return;
            }
            if (!running || Flag("online") || accountId.Length == 0 || !Regex.IsMatch(code, @"\A[A-F0-9]{8}\z") ||
                !Regex.IsMatch(pairing, @"\A[a-f0-9]{64}\z") || deviceAttempt == code || DateTime.UtcNow < deviceRetryAt)
                return;
            deviceAttempt = code;
            try
            {
                if (await RegisterDevice(code, pairing, false))
                {
                    deviceCode = code;
                    devicePairing = pairing;
                    deviceFailures = 0;
                    deviceRetryAt = DateTime.MinValue;
                    return;
                }
                if (deviceFailures == 0)
                    notice = "Достигнут лимит устройств. Отзовите ненужные устройства в профиле на сайте — лобби подключится само.";
            }
            catch
            {
                if (deviceFailures == 0)
                    notice = "Лобби пока не открылось для интернета. Пробуем снова; проверьте вход в аккаунт и соединение.";
            }
            if (deviceAttempt == code)
            {
                deviceAttempt = "";
                deviceRetryAt = DateTime.UtcNow.AddSeconds(Math.Min(60, 5 << Math.Min(deviceFailures++, 4)));
            }
            Render();
        }

        // Finished rounds go to the players' profiles one after another, with this organizer's session. The service
        // keeps each of them on the disk until the site has answered for good (outbox.mjs, RoundReports.cs).
        readonly Queue<Dictionary<string, object>> rounds = new Queue<Dictionary<string, object>>();
        readonly HashSet<string> roundsToldLater = new HashSet<string>();
        string roundUnderway = "";
        DateTime nextRounds = DateTime.MinValue;

        void Tell(object command)
        {
            try
            {
                if (broker != null && acknowledged && !broker.HasExited)
                    brokerInput.WriteLine(json.Serialize(command));
            }
            catch (IOException)
            {
            }
        }

        // Whatever waits is offered again after a sign-in and every ten minutes.
        void AskForRounds()
        {
            if (accountId.Length == 0 || roundUnderway.Length != 0 || Value("unsent").Length == 0 || Value("unsent") == "0" || DateTime.UtcNow < nextRounds)
                return;
            nextRounds = DateTime.UtcNow.AddMinutes(10);
            Tell(new { cmd = "rounds" });
        }

        async void ReportRound(Dictionary<string, object> message)
        {
            var key = FieldValue(message, "key");
            if (accountId.Length == 0 || key.Length == 0 || key == roundUnderway)
                return;
            foreach (var waiting in rounds)
                if (FieldValue(waiting, "key") == key)
                    return;
            rounds.Enqueue(message);
            if (roundUnderway.Length != 0)
                return;
            try
            {
                while (rounds.Count > 0 && !closing)
                {
                    var round = rounds.Dequeue();
                    roundUnderway = FieldValue(round, "key");
                    int epoch = originGeneration;
                    var outcome = await RoundReports.Send(round, Post, delegate { return closing || epoch != originGeneration; }, Task.Delay);
                    if (closing)
                        return;
                    Tell(new Dictionary<string, object> { { "cmd", "round-result" }, { "key", roundUnderway }, { "final", outcome.Final } });
                    if (outcome.Refused > 0)
                        notice = "Сайт не засчитал результаты раунда (игроков: " + outcome.Refused + "). Они остались в журнале на этом компьютере.";
                    else if (!outcome.Final && roundsToldLater.Add(roundUnderway))
                        notice = outcome.SignedOut
                            ? "Результаты раунда ждут отправки (игроков: " + outcome.Unsent + "). Войдите в аккаунт, с которого открыто лобби."
                            : "Результаты раунда пока не дошли до сайта (игроков: " + outcome.Unsent + "). Showbase отправит их сам, когда появится связь.";
                    if (outcome.Refused > 0 || !outcome.Final)
                        Render();
                    RoundReports.Leave(rounds, round, outcome);
                }
            }
            finally
            {
                roundUnderway = "";
            }
        }

        async Task Acquire(string gameId)
        {
            try
            {
                using (var response = await Post("/api/library", new { gameId = gameId }))
                {
                    response.EnsureSuccessStatusCode();
                    await ReadSession(response);
                }
                notice = "Добавлено в библиотеку аккаунта.";
            }
            catch
            {
                notice = "Платформа недоступна или сессия истекла.";
            }
            Render();
        }

        async Task<object> CheckUpdate()
        {
            if (ReleaseInfo.Scope.Length != 0)
                throw new ShellRefusal("Тестовую сборку обновляет организатор.");
            if (updating)
                throw new ShellRefusal("Проверка уже идёт.");
            updating = true;
            updateStatus = "Проверяем выпуск…";
            Render();
            try
            {
                var manifest = await Updates.Check();
                bool newer = new Version(manifest.version) > Updates.Current;
                pendingUpdate = newer ? manifest : null;
                return new Dictionary<string, object> { { "version", manifest.version }, { "newer", newer } };
            }
            catch
            {
                throw new ShellRefusal("Не удалось проверить подписанный выпуск. Текущая установка сохранена.");
            }
            finally
            {
                updating = false;
                updateStatus = "";
                Render();
            }
        }

        DateTime nextUpdateCheck = DateTime.MinValue, lastUpdateCheck = DateTime.MinValue;
        // The client covers its window with the update screen while it downloads and hands over to the installer.
        bool autoInstalling;
        bool autoUpdating;

        // Opening the window (a launch, the tray, the taskbar, a second launch) checks at once, at most every 5 minutes.
        // The launch itself is checked by the first-check timer, once the Host has started its services.
        void UpdateOnOpen()
        {
            if (lastUpdateCheck == DateTime.MinValue || DateTime.UtcNow - lastUpdateCheck < TimeSpan.FromMinutes(5))
                return;
            nextUpdateCheck = DateTime.MinValue;
            AutoUpdate();
        }

        // Installed Hosts keep themselves current: a newer signed release is installed as soon as
        // no lobby is running, checked on opening and then hourly. A running lobby is never interrupted.
        async void AutoUpdate()
        {
            if (autoUpdating || updating || closing || ReleaseInfo.Scope.Length != 0 ||
                !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SHOWBASE_PROFILE")))
                return;
            autoUpdating = true;
            try
            {
                if (DateTime.UtcNow >= nextUpdateCheck)
                {
                    lastUpdateCheck = DateTime.UtcNow;
                    nextUpdateCheck = DateTime.UtcNow.AddHours(1);
                    var manifest = await Updates.Check();
                    if (new Version(manifest.version) > Updates.Current)
                        pendingUpdate = manifest;
                }
                if (pendingUpdate == null || Flag("running") || busy || closing)
                    return;
                var target = pendingUpdate;
                updating = true;
                autoInstalling = true;
                updateStatus = "Обновляем Showbase до версии " + target.version + "…";
                Render();
                var setup = await Updates.Download(target);
                if (Flag("running") || busy || closing)
                    return;
                Updates.LaunchVerified(setup, target, "--update");
                Close();
            }
            catch
            {
                pendingUpdate = null;
                autoInstalling = false;
                nextUpdateCheck = DateTime.UtcNow.AddMinutes(30);
            }
            finally
            {
                autoUpdating = false;
                if (updating && !closing)
                {
                    updating = false;
                    autoInstalling = false;
                    updateStatus = "";
                    Render();
                }
            }
        }

        async Task InstallUpdate()
        {
            var manifest = pendingUpdate;
            if (manifest == null || updating)
                throw new ShellRefusal("Сначала проверьте обновления.");
            if (Flag("running") || busy)
                throw new ShellRefusal("Завершите игру перед обновлением.");
            updating = true;
            updateStatus = "Загружаем подписанный выпуск…";
            Render();
            try
            {
                var setup = await Updates.Download(manifest);
                if (Flag("running") || busy || closing)
                    throw new ShellRefusal("Завершите игру перед обновлением.");
                Updates.LaunchVerified(setup, manifest, "--update");
                Close();
            }
            catch (ShellRefusal)
            {
                throw;
            }
            catch
            {
                throw new ShellRefusal("Не удалось загрузить подписанный выпуск. Текущая установка сохранена.");
            }
            finally
            {
                updating = false;
                updateStatus = "";
                Render();
            }
        }

        bool AutostartAvailable
        {
            get { return ReleaseInfo.Scope.Length == 0 && String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SHOWBASE_PROFILE")); }
        }

        bool AutostartEnabled()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunKey))
                    return key != null && (string)key.GetValue("ShowbaseHost", "") == "\"" + Application.ExecutablePath + "\"";
            }
            catch
            {
                return false;
            }
        }

        // An update installs a new version folder beside the old one. Autostart chosen in an older version
        // still names that version's program: it now names this one, or Windows would start the old version.
        void FollowAutostart()
        {
            if (!AutostartAvailable)
                return;
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunKey, true))
                {
                    if (key == null)
                        return;
                    string current = Application.ExecutablePath;
                    string named = ((key.GetValue("ShowbaseHost", "") as string) ?? "").Trim().Trim('"');
                    if (named.Length == 0 || String.Equals(named, current, StringComparison.OrdinalIgnoreCase))
                        return;
                    string folder = Path.GetDirectoryName(Path.GetDirectoryName(current));
                    string namedFolder = Path.GetDirectoryName(Path.GetDirectoryName(Path.GetFullPath(named)));
                    if (String.Equals(folder, namedFolder, StringComparison.OrdinalIgnoreCase) &&
                        String.Equals(Path.GetFileName(named), Path.GetFileName(current), StringComparison.OrdinalIgnoreCase))
                        key.SetValue("ShowbaseHost", "\"" + current + "\"", RegistryValueKind.String);
                }
            }
            catch
            {
                // Autostart stays as it was; the settings page shows it off for this version.
            }
        }

        void SetAutostart(bool enabled)
        {
            if (!AutostartAvailable)
                throw new ShellRefusal("Автозапуск недоступен в тестовой сборке.");
            string launch = "\"" + Application.ExecutablePath + "\"";
            try
            {
                using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
                {
                    if (enabled)
                        key.SetValue("ShowbaseHost", launch, RegistryValueKind.String);
                    else if ((string)key.GetValue("ShowbaseHost", "") == launch)
                        key.DeleteValue("ShowbaseHost", false);
                }
            }
            catch
            {
                throw new ShellRefusal("Не удалось изменить автозапуск Windows.");
            }
        }

        Dictionary<string, object> Model()
        {
            var library = new List<string>(entitlements);
            return new Dictionary<string, object>
            {
                { "host", new Dictionary<string, object>
                    {
                        { "version", ReleaseInfo.Version },
                        { "build", ReleaseInfo.Build },
                        { "preview", ReleaseInfo.Scope.Length != 0 },
                        { "lab", LotomalLab },
                        { "site", PublicSite }
                    }
                },
                { "runtime", state },
                { "acknowledged", acknowledged },
                { "busy", busy },
                { "stopped", brokerStopped },
                { "notice", notice },
                { "events", events.ToArray() },
                { "account", new Dictionary<string, object>
                    {
                        { "id", accountId },
                        { "name", displayName },
                        { "avatar", avatar },
                        { "twitchAvatar", twitchPicture },
                        { "style", profileStyle },
                        { "twitch", twitchLinked },
                        { "discovery", discovery },
                        { "library", library },
                        { "signingIn", attempt != null },
                        { "signingOut", loggingOut },
                        { "cloud", web.Scheme == Uri.UriSchemeHttps }
                    }
                },
                { "streams", new Dictionary<string, object>
                    {
                        { "loading", streamLoading },
                        { "status", streamStatus },
                        { "items", streams }
                    }
                },
                { "update", new Dictionary<string, object>
                    {
                        { "busy", updating },
                        { "status", updateStatus },
                        { "installing", autoInstalling },
                        { "pending", pendingUpdate == null ? "" : pendingUpdate.version }
                    }
                },
                { "autostart", new Dictionary<string, object>
                    {
                        { "available", AutostartAvailable },
                        { "enabled", AutostartEnabled() }
                    }
                }
            };
        }
    }

    // A room screen served by this computer's Host (organizer, operator, OBS preview, local player) in its own
    // Showbase window. It shares the client's WebView2 profile but has no bridge: the page reaches only its room origin.
    sealed class RoomWindow : Form
    {
        readonly WebView2 view;
        Uri start;
        bool loaded;
        readonly string origin;
        readonly bool developer;
        readonly Action<string> external;
        readonly CoreWebView2Environment environment;

        public RoomWindow(CoreWebView2Environment environment, Uri start, string title, Icon icon, bool developer, Action<string> external)
        {
            this.environment = environment;
            this.start = start;
            this.developer = developer;
            this.external = external;
            origin = start.GetLeftPart(UriPartial.Authority);
            Text = title;
            Icon = icon;
            BackColor = Color.FromArgb(8, 8, 8);
            StartPosition = FormStartPosition.CenterScreen;
            KeyPreview = true;
            var area = Screen.FromPoint(Cursor.Position).WorkingArea;
            Size = new Size(Math.Min(area.Width * 9 / 10, 1600), Math.Min(area.Height * 9 / 10, 1000));
            MinimumSize = new Size(Math.Min(420, area.Width), Math.Min(420, area.Height));
            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(8, 8, 8), AccessibleName = title };
            Controls.Add(view);
            Load += Begin;
            KeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.F11)
                    FullScreen(FormBorderStyle != FormBorderStyle.None);
                else if (e.KeyCode == Keys.Escape && FormBorderStyle == FormBorderStyle.None)
                    FullScreen(false);
            };
        }

        // A new link stops the one this window was opened with. A page that is up gets it as a new #fragment, without
        // a reload, and uses it only when it is not in the room.
        public void Renew(Uri link)
        {
            if (!Regex.IsMatch(link.Fragment, "^#[0-9a-f]{64}$"))
                return;
            var core = view.CoreWebView2;
            if (core == null)
                start = link;
            else if (!loaded)
                core.Navigate(link.AbsoluteUri);
            else if (SameOrigin(core.Source))
                core.ExecuteScriptAsync("location.hash='" + link.Fragment + "'");
        }

        bool SameOrigin(string uri)
        {
            Uri target;
            return Uri.TryCreate(uri, UriKind.Absolute, out target) && target.GetLeftPart(UriPartial.Authority) == origin;
        }

        // A player page signs in through Twitch in this window: the site's /api/twitch/start sends it to Twitch's
        // sign-in pages and Twitch sends it back to the site. Those pages stay here; any other address opens in
        // the system browser, as before.
        static bool TwitchSignIn(string uri)
        {
            Uri target;
            return Uri.TryCreate(uri, UriKind.Absolute, out target) && target.Scheme == "https" && target.IsDefaultPort &&
                target.UserInfo.Length == 0 && (target.Host == "id.twitch.tv" || target.Host == "www.twitch.tv" || target.Host == "passport.twitch.tv");
        }

        void OpenOutside(string uri)
        {
            try
            {
                external(uri);
            }
            catch
            {
            }
        }

        void FullScreen(bool on)
        {
            FormBorderStyle = on ? FormBorderStyle.None : FormBorderStyle.Sizable;
            WindowState = on ? FormWindowState.Maximized : FormWindowState.Normal;
        }

        async void Begin(object sender, EventArgs args)
        {
            try
            {
                await view.EnsureCoreWebView2Async(environment);
                var core = view.CoreWebView2;
                var settings = core.Settings;
                settings.AreDevToolsEnabled = developer;
                settings.AreDefaultContextMenusEnabled = developer;
                settings.AreHostObjectsAllowed = false;
                settings.IsWebMessageEnabled = false;
                settings.IsStatusBarEnabled = false;
                settings.IsPasswordAutosaveEnabled = false;
                settings.IsGeneralAutofillEnabled = false;
                core.NavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e)
                {
                    if (SameOrigin(e.Uri) || TwitchSignIn(e.Uri))
                        return;
                    e.Cancel = true;
                    OpenOutside(e.Uri);
                };
                core.FrameNavigationStarting += delegate(object s, CoreWebView2NavigationStartingEventArgs e)
                {
                    // Twitch's sign-in page brings its own frames (the check that a person signs in).
                    if (!SameOrigin(e.Uri) && !TwitchSignIn(core.Source))
                        e.Cancel = true;
                };
                core.NewWindowRequested += delegate(object s, CoreWebView2NewWindowRequestedEventArgs e)
                {
                    e.Handled = true;
                    OpenOutside(e.Uri);
                };
                core.PermissionRequested += delegate(object s, CoreWebView2PermissionRequestedEventArgs e)
                {
                    // Only the table with cameras asks for them, and only after its own «Включить камеру» is pressed.
                    bool device = e.PermissionKind == CoreWebView2PermissionKind.Camera || e.PermissionKind == CoreWebView2PermissionKind.Microphone;
                    e.State = device && SameOrigin(e.Uri) && SameOrigin(core.Source) && new Uri(core.Source).AbsolutePath == "/poker/"
                        ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
                    // Remembered, the answer would hold for every page of this address; the program answers anew each time.
                    e.SavesInProfile = false;
                };
                core.DownloadStarting += delegate(object s, CoreWebView2DownloadStartingEventArgs e) { e.Cancel = true; };
                core.ContainsFullScreenElementChanged += delegate { FullScreen(core.ContainsFullScreenElement); };
                core.ProcessFailed += delegate(object s, CoreWebView2ProcessFailedEventArgs e)
                {
                    if (!IsDisposed && e.ProcessFailedKind != CoreWebView2ProcessFailedKind.BrowserProcessExited)
                        core.Reload();
                };
                core.NavigationCompleted += delegate(object s, CoreWebView2NavigationCompletedEventArgs e) { loaded = e.IsSuccess; };
                core.Navigate(start.AbsoluteUri);
            }
            catch
            {
                // Without a working view the screen still opens in the system browser.
                OpenOutside(start.AbsoluteUri);
                Close();
            }
        }
    }
}
