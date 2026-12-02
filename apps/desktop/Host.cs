using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Showbase
{
    static class Entry
    {
        [STAThread]
        static void Main()
        {
            bool first;
            using (var single = new Mutex(true, "Local\\Showbase.Host.Alpha", out first))
            {
                if (!first)
                {
                    MessageBox.Show("Showbase Host уже открыт. Откройте его через системный трей.", "Showbase");
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new HostWindow());
            }
        }
    }

    class ModuleArt : Control
    {
        Image Photo;
        readonly string gameTitle, category, moduleVersion;
        public ModuleArt(string title, string group, string version, string asset)
        {
            gameTitle = title;
            category = group;
            moduleVersion = version;
            if (!String.IsNullOrEmpty(asset) && asset == Path.GetFileName(asset))
                Photo = Image.FromFile(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "art", asset));
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && Photo != null)
            {
                Photo.Dispose();
                Photo = null;
            }

            base.Dispose(disposing);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.FromArgb(34, 42, 35));
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            if (Photo != null)
            {
                var scale = Math.Max((double)Width / Photo.Width, (double)Height / Photo.Height);
                var drawn = new Size((int)(Photo.Width * scale), (int)(Photo.Height * scale));
                g.DrawImage(Photo, new Rectangle((Width - drawn.Width) / 2, (Height - drawn.Height) / 2, drawn.Width, drawn.Height));
            }

            using (var wash = new LinearGradientBrush(new Point(0, 0), new Point(Width, 0), Color.FromArgb(237, 16, 19, 24), Color.FromArgb(25, 16, 19, 24)))
                g.FillRectangle(wash, 0, 0, Width, Height);
            using (var f = new Font("Segoe UI", 10, FontStyle.Bold))
            using (var b = new SolidBrush(Color.FromArgb(194, 249, 114)))
                g.DrawString("SHOWBASE  /  " + category.ToUpperInvariant(), f, b, 22, 18);
            using (var f = new Font("Segoe UI", 30, FontStyle.Bold))
            using (var b = new SolidBrush(Color.FromArgb(241, 241, 234)))
                g.DrawString(gameTitle, f, b, 18, 50);
            using (var f = new Font("Segoe UI", 10))
            using (var b = new SolidBrush(Color.LightGray))
                g.DrawString("Версия " + moduleVersion, f, b, 24, 116);
        }
    }

    class HostWindow : Form
    {
        static readonly Color Bg = Color.FromArgb(16, 19, 24), Side = Color.FromArgb(22, 26, 32), Card = Color.FromArgb(34, 40, 48), Ink = Color.FromArgb(241, 241, 234), Muted = Color.FromArgb(163, 174, 184), Lime = Color.FromArgb(194, 249, 114);
        readonly FlowLayoutPanel body = new FlowLayoutPanel(), nav = new FlowLayoutPanel();
        readonly Label foot = new Label();
        readonly NotifyIcon tray = new NotifyIcon();
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        readonly List<Button> navigation = new List<Button>();
        readonly HttpClient http;
        const string PublicSite = "https://showbase-swart.vercel.app";
        Uri web { get { return Flag("publicPilot") ? new Uri(PublicSite) : PlatformOrigin(); } }
        static Uri PlatformOrigin()
        {
            int port;
            var configured = Environment.GetEnvironmentVariable("SHOWBASE_PLATFORM_PORT");
            if (!Int32.TryParse(configured, out port) || port < 1 || port > 65535)
                port = 4380;
            return new Uri("http://127.0.0.1:" + port);
        }

        Process broker;
        Dictionary<string, object> state = new Dictionary<string, object>();
        string tab = "library", lastState = "", notice = "", email = "";
        bool busy = true, closing = false, acknowledged = false;
        readonly HashSet<string> entitlements = new HashSet<string>();
        bool acquired
        {
            get
            {
                return entitlements.Contains(Value("gameId"));
            }
        }

        string displayName = "";
        public HostWindow()
        {
            Text = "Showbase Host · Alpha 0.2";
            Name = "ShowbaseHost";
            AccessibleName = "Showbase Host";
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(984, 685);
            MinimumSize = new Size(915, 640);
            Font = new Font("Segoe UI", 10);
            AutoScaleMode = AutoScaleMode.Dpi;
            BackColor = Bg;
            ForeColor = Ink;
            var handler = new HttpClientHandler
            {
                UseProxy = false,
                AllowAutoRedirect = false,
                UseCookies = true,
                CookieContainer = new CookieContainer()
            };
            http = new HttpClient(handler)
            {
                Timeout = TimeSpan.FromSeconds(6)
            };

            var left = new Panel
            {
                Dock = DockStyle.Left,
                Width = 205,
                BackColor = Side,
                Padding = new Padding(16, 24, 12, 20)
            };
            var logo = new Panel
            {
                Dock = DockStyle.Top,
                Height = 64
            };
            var brandIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            logo.Controls.Add(new PictureBox { Left = 5, Top = 6, Width = 30, Height = 30, Image = brandIcon.ToBitmap(), SizeMode = PictureBoxSizeMode.StretchImage });
            logo.Controls.Add(new Label { Text = "SHOWBASE", Left = 42, Top = 5, Width = 134, Height = 35, Font = new Font("Segoe UI", 15, FontStyle.Bold), ForeColor = Ink });
            nav.Dock = DockStyle.Fill;
            nav.FlowDirection = FlowDirection.TopDown;
            nav.WrapContents = false;
            Navigation("library", "Библиотека");
            Navigation("store", "Магазин");
            Navigation("lobby", "Лобби");
            Navigation("settings", "Настройки");
            Navigation("account", "Аккаунт");
            var site = Button("Сайт Showbase ↗", 169, delegate
            {
                Open(Flag("publicPilot") ? PublicSite : web.AbsoluteUri);
            });
            site.BackColor = Side;
            site.ForeColor = Muted;
            site.TextAlign = ContentAlignment.MiddleLeft;
            site.Padding = new Padding(13, 0, 0, 0);
            nav.Controls.Add(site);
            foot.Dock = DockStyle.Bottom;
            foot.Height = 68;
            foot.ForeColor = Muted;
            foot.Text = "Showbase Host\nWindows   /   Alpha 0.2";
            foot.TextAlign = ContentAlignment.BottomLeft;
            left.Controls.Add(nav);
            left.Controls.Add(logo);
            left.Controls.Add(foot);
            body.Dock = DockStyle.Fill;
            body.AutoScroll = true;
            body.FlowDirection = FlowDirection.TopDown;
            body.WrapContents = false;
            body.Padding = new Padding(30, 24, 22, 22);
            body.BackColor = Bg;
            Controls.Add(body);
            Controls.Add(left);
            var menu = new ContextMenuStrip();
            menu.Items.Add("Открыть Showbase", null, delegate
            {
                Restore();
            });
            menu.Items.Add("Выход", null, delegate
            {
                Close();
            });
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            tray.Icon = Icon;
            tray.Text = "Showbase Host";
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate
            {
                Restore();
            };
            tray.Visible = true;
            Resize += delegate
            {
                if (WindowState == FormWindowState.Minimized)
                    Hide();
            };
            Shown += delegate
            {
                Render();
                StartBroker();
            };
            FormClosing += ClosingApp;
        }

        void Restore()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        void Navigation(string key, string label)
        {
            var b = Button(label, 169, delegate
            {
                tab = key;
                notice = "";
                Render();
            });
            b.Tag = key;
            b.TextAlign = ContentAlignment.MiddleLeft;
            b.Padding = new Padding(13, 0, 0, 0);
            b.Margin = new Padding(0, 1, 0, 4);
            nav.Controls.Add(b);
            navigation.Add(b);
        }

        Button Button(string label, int width, Action action, bool primary = false)
        {
            var b = new Button
            {
                Text = label,
                AccessibleName = label,
                Width = width,
                Height = 38,
                FlatStyle = FlatStyle.Flat,
                BackColor = primary ? Lime : Card,
                ForeColor = primary ? Bg : Ink,
                Cursor = Cursors.Hand,
                TextAlign = ContentAlignment.MiddleCenter,
                Margin = new Padding(0, 3, 8, 3),
                UseVisualStyleBackColor = false
            };
            b.FlatAppearance.BorderSize = 0;
            b.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(211, 255, 146) : Color.FromArgb(52, 62, 73);
            b.Click += delegate
            {
                try
                {
                    action();
                }
                catch (Exception)
                {
                    notice = "Не удалось выполнить действие.";
                    Render();
                }
            };
            return b;
        }

        int Span
        {
            get
            {
                return Math.Max(505, body.ClientSize.Width - 80);
            }
        }

        Label Line(string text, int size, int height, Color color, bool bold = false)
        {
            var l = new Label
            {
                Text = text,
                Width = Span,
                Height = height,
                TextAlign = ContentAlignment.MiddleLeft,
                Font = new Font("Segoe UI", size, bold ? FontStyle.Bold : FontStyle.Regular),
                ForeColor = color,
                Margin = new Padding(0, 0, 0, 4)
            };
            body.Controls.Add(l);
            return l;
        }

        void Head(string title, string text)
        {
            Line(title, 24, 49, Ink, true);
            Line(text, 10, 38, Muted);
        }

        void Hero()
        {
            var modules = state.ContainsKey("games") ? state["games"] as System.Collections.IEnumerable : null;
            var choices = new List<KeyValuePair<string, string>>();
            if (modules != null)
                foreach (var row in modules)
                {
                    var m = row as Dictionary<string, object>;
                    if (m != null)
                        choices.Add(new KeyValuePair<string, string>(Convert.ToString(m["id"]), Convert.ToString(m["title"])));
                }

            if (choices.Count > 1)
            {
                var picker = new ComboBox
                {
                    Width = Span,
                    DropDownStyle = ComboBoxStyle.DropDownList,
                    Enabled = !Flag("running") && !busy,
                    DisplayMember = "Value",
                    ValueMember = "Key",
                    DataSource = choices
                };
                picker.SelectedValue = Value("gameId");
                picker.SelectionChangeCommitted += delegate
                {
                    Send(new { cmd = "select", value = picker.SelectedValue });
                };
                body.Controls.Add(picker);
            }

            body.Controls.Add(new ModuleArt(Value("gameTitle"), Value("category"), Value("version"), Value("art")) { Width = Span, Height = 150, Margin = new Padding(0, 5, 0, 14), AccessibleName = Value("gameTitle") });
        }

        void Row(params Button[] buttons)
        {
            var row = new FlowLayoutPanel
            {
                Width = Span,
                AutoSize = true,
                FlowDirection = FlowDirection.LeftToRight,
                Margin = new Padding(0, 1, 0, 8)
            };
            row.Controls.AddRange(buttons);
            body.Controls.Add(row);
        }

        bool Flag(string key)
        {
            return state.ContainsKey(key) && state[key] is bool && (bool)state[key];
        }

        string Value(string key)
        {
            return state.ContainsKey(key) && state[key] != null ? state[key].ToString() : "";
        }

        string Mode
        {
            get
            {
                switch (Value("mode"))
                {
                    case "direct-only":
                        return "Прямой WebRTC";
                    case "prefer-direct":
                        return "WebRTC с резервом";
                    default:
                        return "Защищённый relay";
                }
            }
        }

        void Jump(string key)
        {
            tab = key;
            notice = "";
            Render();
        }

        Button Cmd(string title, int width, string cmd, bool enabled = true, bool primary = false)
        {
            var b = Button(title, width, delegate
            {
                Send(cmd);
            }, primary);
            b.Enabled = enabled && !busy;
            return b;
        }

        Button Link(string title, string role, bool open, int width, bool primary = false)
        {
            var b = Button(title, width, delegate
            {
                Send(new { cmd = "link", role = role, open = open });
            }, primary);
            b.Enabled = Flag("localReady") && !busy && (role.StartsWith("local_") || Flag("online"));
            return b;
        }

        void Render()
        {
            if (IsDisposed || closing)
                return;
            body.SuspendLayout();
            while (body.Controls.Count > 0)
            {
                var c = body.Controls[0];
                body.Controls.RemoveAt(0);
                c.Dispose();
            }

            foreach (var item in navigation)
            {
                bool on = (string)item.Tag == tab;
                item.BackColor = on ? Card : Side;
                item.ForeColor = on ? Lime : Muted;
            }

            if (tab == "library")
            {
                Head("Библиотека", "Установленные игровые модули на этом компьютере.");
                Hero();
                if (Flag("installed"))
                {
                    Line("Установлено  ·  версия " + Value("version"), 11, 32, Lime);
                    Row(Button(Flag("running") ? "Управление лобби" : "Открыть лобби", 185, delegate
                    {
                        Jump("lobby");
                    }, true), Button("О модуле", 110, delegate
                    {
                        Jump("store");
                    }));
                }
                else
                {
                    Line(Value("gameTitle") + " доступен для установки", 14, 40, Ink, true);
                    Row(Button("Открыть магазин", 174, delegate
                    {
                        Jump("store");
                    }, true));
                }
            }
            else if (tab == "store")
            {
                Head("Магазин", "Доступный модуль Showbase для локальной установки.");
                Hero();
                Line("О модуле", 16, 38, Ink, true);
                Line(Value("summary"), 11, 70, Muted);
                if (Flag("installed"))
                {
                    Line("Установлена версия " + Value("version"), 10, 30, Lime);
                    Row(Button("В библиотеку", 135, delegate
                    {
                        Jump("library");
                    }, true), Cmd("Проверить пакет", 146, "install", !Flag("running")), Button("Удалить модуль", 145, delegate
                    {
                        if (!Flag("running") && MessageBox.Show(this, "Удалить файлы модуля? Сохранённые комнаты останутся в хранилище.", "Showbase", MessageBoxButtons.YesNo) == DialogResult.Yes)
                            Send("remove");
                    }));
                }
                else
                    Row(Cmd("Установить " + Value("gameTitle"), 192, "install", true, true));
                if (email != "" && !acquired)
                    Row(Button("Добавить в аккаунт", 179, async delegate
                    {
                        try
                        {
                            using (var response = await Post("/api/library", new { gameId = Value("gameId") }))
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
                    }));
            }
            else if (tab == "lobby")
            {
                Head("Лобби", "Управление игровой сессией на вашем Host.");
                if (!Flag("running"))
                {
                    Hero();
                    Line(Flag("recover") ? "Есть сохранённая комната" : "Новая игровая комната", 15, 33, Ink, true);
                    Line("Режим подключения  ·  " + Mode, 11, 33, Muted);
                    if (Flag("recover"))
                        Row(Cmd("Продолжить лобби", 175, "recover", Flag("installed"), true), Cmd("Создать новое", 155, "start", Flag("installed")));
                    else
                        Row(Cmd("Создать лобби", 165, "start", Flag("installed"), true));
                    if (!Flag("installed"))
                        Row(Button("Установить модуль", 173, delegate
                        {
                            Jump("store");
                        }));
                }
                else
                {
                    Line(Flag("online") ? "●  На связи с relay" : "●  Локальное управление", 11, 27, Lime, true);
                    Line(Value("code"), 28, 64, Ink, true);
                    if (Flag("publicPilot")) {
                        if (!Flag("online")) Line("Ожидаем привязки устройства или восстановления связи.", 10, 30, Muted);
                        bool revoke = Flag("online");
                        Row(Button(revoke ? "Отозвать доступ" : "Разрешить устройство", 190, async delegate {
                            if (email == "") { Jump("account"); return; }
                            if (revoke && MessageBox.Show(this, "Отключить игроков и отозвать доступ этой комнаты?", "Showbase", MessageBoxButtons.YesNo) != DialogResult.Yes) return;
                            try {
                                using (var response = await Post("/api/device", new { code=Value("code"), device=Value("pairingId"), revoke=revoke })) {
                                    response.EnsureSuccessStatusCode();
                                }
                                notice = revoke ? "Доступ отозван." : "Устройство привязано. Host подключается.";
                            } catch { notice = "Не удалось изменить доступ. Проверьте аккаунт и соединение."; }
                            Render();
                        }));
                    }
                    Line(Mode + "   ·   Ревизия " + Value("revision"), 11, 32, Muted);
                    Row(Link("Управление игрой", "local_owner", true, 184, true), Link("Открыть как игрок", "player", true, 169));
                    Line(Flag("guestOpen") ? "Приглашения" : "Одноразовые приглашения · 5 минут", 15, 37, Ink, true);
                    Row(Link("Ссылка игрока", "player", false, 145), Link("Для зрителя", "spectator", false, 130), Link("Для оператора", "admin", false, 142));
                    Row(Link("OBS Browser Source", "local_overlay", false, 179), Link("Открыть overlay", "local_overlay", true, 145));
                    Line("Ссылки этой локальной сборки открываются на том же компьютере.", 10, 34, Muted);
                    Row(Button("Остановить лобби", 161, delegate
                    {
                        if (MessageBox.Show(this, "Остановить сервер и сохранить комнату?", "Showbase", MessageBoxButtons.YesNo) == DialogResult.Yes)
                            Send("stop");
                    }));
                }
            }
            else if (tab == "settings")
            {
                Head("Настройки", "Подключение игроков и хранение комнат на компьютере.");
                var publicPilot = new CheckBox { Text = "Публичный пилот Showbase", Checked = Flag("publicPilot"), Enabled = !Flag("running") && !busy, Width = Span, Height = 34 };
                publicPilot.CheckedChanged += delegate { email = ""; entitlements.Clear(); Send(new { cmd = "public-pilot", value = publicPilot.Checked }); };
                body.Controls.Add(publicPilot);
                Line("Для первой публичной комнаты войдите в аккаунт Showbase, создайте лобби и нажмите «Разрешить устройство».", 10, 44, Muted);
                Line("Транспорт комнаты", 15, 38, Ink, true);
                var select = new ComboBox
                {
                    DropDownStyle = ComboBoxStyle.DropDownList,
                    Width = 330,
                    Margin = new Padding(0, 2, 0, 8),
                    Enabled = !Flag("running") && !busy
                };
                select.Items.AddRange(new string[] { "Защищённый relay", "Прямой WebRTC без резерва", "WebRTC с резервным relay" });
                select.SelectedIndex = Value("mode") == "prefer-direct" ? 2 : Value("mode") == "direct-only" ? 1 : 0;
                select.SelectionChangeCommitted += delegate
                {
                    int n = select.SelectedIndex;
                    if (n > 0 && MessageBox.Show(this, "Прямое соединение раскрывает сетевые адреса Host участникам. Разрешить для комнат этого компьютера?", "Согласие организатора", MessageBoxButtons.YesNo) != DialogResult.Yes)
                    {
                        Render();
                        return;
                    }

                    Send(new { cmd = "mode", value = new[] { "protected", "direct-only", "prefer-direct" }[n] });
                };
                body.Controls.Add(select);
                Line("Защищённый режим скрывает адрес Host. Прямое подключение требует согласия организатора.", 10, 54, Muted);
                var guests = new CheckBox
                {
                    Text = "Разрешить вход по коду в новые комнаты",
                    Width = Span,
                    Height = 34,
                    Checked = Flag("guestOpen"),
                    Enabled = !Flag("running") && !busy
                };
                guests.CheckedChanged += delegate
                {
                    Send(new { cmd = "guests", value = guests.Checked });
                };
                body.Controls.Add(guests);
                Line("Когда вход по коду закрыт, новому игроку или зрителю нужна одноразовая ссылка на 5 минут.", 10, 44, Muted);
                var list = new CheckBox
                {
                    Text = "Показывать запущенную комнату в локальном списке лобби",
                    Width = Span,
                    Height = 38,
                    Checked = Flag("listed"),
                    Enabled = Flag("guestOpen") && !busy
                };
                list.CheckedChanged += delegate
                {
                    Send(new { cmd = "listed", value = list.Checked });
                };
                body.Controls.Add(list);
                var updateButton = Button("Проверить обновления", 185, async delegate {
                    try {
                        var manifest = await Updates.Check();
                        if (new Version(manifest.version) <= Updates.Current) { notice = "Установлена актуальная версия."; Render(); return; }
                        if (Flag("running") || busy) { notice = "Завершите игру перед обновлением."; Render(); return; }
                        if (MessageBox.Show(this, "Установить подписанное обновление " + manifest.version + "?", "Showbase", MessageBoxButtons.YesNo) != DialogResult.Yes) return;
                        var setup = await Updates.Download(manifest);
                        if (Flag("running") || busy || closing) return;
                        Process.Start(new ProcessStartInfo(setup) { UseShellExecute = true });
                        Close();
                    } catch { notice = "Не удалось проверить подписанный выпуск. Текущая установка сохранена."; Render(); }
                });
                updateButton.Enabled = !Flag("running") && !busy;
                Row(updateButton);
                Line("Локальное хранилище", 15, 45, Ink, true);
                Line(Value("data"), 10, 38, Muted);
                var change = Button("Выбрать папку", 153, delegate
                {
                    using (var dlg = new FolderBrowserDialog())
                    {
                        dlg.Description = "Родительская папка для ShowbaseData. Старые данные остаются в прежней папке.";
                        if (dlg.ShowDialog(this) == DialogResult.OK)
                            Send(new { cmd = "storage", value = dlg.SelectedPath });
                    }
                });
                change.Enabled = !Flag("running") && !busy;
                Row(change);
            }
            else if (tab == "account")
            {
                Account();
            }

            if (busy && tab != "account")
                Line("Выполняется…", 10, 28, Muted);
            if (notice != "")
                Line(notice, 10, 48, Lime);
            body.ResumeLayout();
        }

        TextBox Field(string label, bool secret)
        {
            Line(label, 10, 25, Muted);
            var t = new TextBox
            {
                AccessibleName = label,
                Width = 340,
                UseSystemPasswordChar = secret,
                BorderStyle = BorderStyle.FixedSingle,
                BackColor = Card,
                ForeColor = Ink,
                MaxLength = secret ? 128 : 254,
                Margin = new Padding(0, 2, 0, 10)
            };
            body.Controls.Add(t);
            return t;
        }

        void Account()
        {
            Head("Аккаунт", "Профиль платформы Showbase. Локальные комнаты доступны без входа.");
            if (email != "")
            {
                Line(displayName, 16, 42, Ink, true);
                Line(email, 11, 31, Muted);
                Line(acquired ? "В библиотеке аккаунта: " + Value("gameTitle") : "Библиотека аккаунта пока пуста", 11, 32, Muted);
                Row(Button("Открыть магазин", 174, delegate
                {
                    Jump("store");
                }, true), Button("Выйти", 100, async delegate
                {
                    try
                    {
                        using (var response = await Post("/api/logout", new { }))
                        {
                            response.EnsureSuccessStatusCode();
                        }

                        email = "";
                        entitlements.Clear();
                        displayName = "";
                        notice = "Вы вышли.";
                        Render();
                    }
                    catch
                    {
                        notice = "Платформа недоступна.";
                        Render();
                    }
                }));
                return;
            }

            var login = Field("Почта", false);
            var password = Field("Пароль", true);
            var submit = Button("Войти", 114, async delegate
            {
                var address = login.Text.Trim();
                var secret = password.Text;
                password.Clear();
                try
                {
                    using (var r = await Post("/api/login", new { email = address, password = secret }))
                    {
                        if (!r.IsSuccessStatusCode)
                        {
                            notice = "Войти не удалось. Проверьте почту и пароль.";
                            Render();
                            return;
                        }

                        await ReadSession(r);
                    }

                    if (email == "")
                    {
                        notice = "Для входа требуется подтверждение аккаунта.";
                        Render();
                        return;
                    }

                    notice = "Вход выполнен.";
                    Render();
                }
                catch
                {
                    notice = "Локальная веб-платформа недоступна.";
                    Render();
                }
            }, true);
            Row(submit, Button("Регистрация на сайте", 191, delegate
            {
                Open(web + "#register");
            }));
        }

        async Task ReadSession(HttpResponseMessage r)
        {
            var s = json.Deserialize<Dictionary<string, object>>(await r.Content.ReadAsStringAsync());
            var user = s["user"] as Dictionary<string, object>;
            email = user == null ? "" : Convert.ToString(user["email"]);
            displayName = user == null ? "" : Convert.ToString(user["name"]);
            entitlements.Clear();
            var titles = s["library"] as System.Collections.IEnumerable;
            if (titles != null)
                foreach (var id in titles)
                    entitlements.Add(Convert.ToString(id));
        }

        async Task<HttpResponseMessage> Post(string path, object value)
        {
            var target = web;
            using (var req = new HttpRequestMessage(HttpMethod.Post, new Uri(target, path))) {
                req.Headers.Add("Origin", target.GetLeftPart(UriPartial.Authority));
                req.Content = new StringContent(json.Serialize(value), Encoding.UTF8, "application/json");
                return await http.SendAsync(req);
            }
        }

        void Open(string url)
        {
            var uri = new Uri(url);
            if (!(uri.Scheme == "http" && uri.Host == "127.0.0.1") && uri.GetLeftPart(UriPartial.Authority) != PublicSite)
                throw new InvalidDataException();
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
        }

        void StartBroker()
        {
            try
            {
                var root = AppDomain.CurrentDomain.BaseDirectory;
                var psi = new ProcessStartInfo(Path.Combine(root, "runtime", "node.exe"), "supervisor.mjs")
                {
                    WorkingDirectory = Path.Combine(root, "runtime"),
                    WindowStyle = ProcessWindowStyle.Hidden,
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    RedirectStandardInput = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8
                };
                psi.EnvironmentVariables.Remove("NODE_OPTIONS");
                broker = new Process
                {
                    StartInfo = psi,
                    EnableRaisingEvents = true
                };
                broker.OutputDataReceived += (s, e) =>
                {
                    if (e.Data != null && !closing && IsHandleCreated)
                    {
                        try
                        {
                            BeginInvoke((Action)(() => Message(e.Data)));
                        }
                        catch (InvalidOperationException)
                        {
                        }
                    }
                };
                broker.ErrorDataReceived += delegate
                {
                };
                broker.Exited += delegate
                {
                    if (!closing && IsHandleCreated)
                        try
                        {
                            BeginInvoke((Action)(() =>
                            {
                                busy = false;
                                state.Clear();
                                notice = "Процесс Host остановлен. Откройте клиент заново.";
                                Render();
                            }));
                        }
                        catch (InvalidOperationException)
                        {
                        }
                };
                broker.Start();
                broker.BeginOutputReadLine();
                broker.BeginErrorReadLine();
            }
            catch
            {
                busy = false;
                notice = "Не удалось запустить встроенный runtime. Проверьте установку.";
                Render();
            }
        }

        void Send(string command)
        {
            Send(new { cmd = command });
        }

        void Send(object command)
        {
            if (broker == null || broker.HasExited)
            {
                notice = "Runtime недоступен.";
                Render();
                return;
            }

            busy = true;
            notice = "";
            broker.StandardInput.WriteLine(json.Serialize(command));
        }

        void Message(string line)
        {
            if (closing)
                return;
            try
            {
                var message = json.Deserialize<Dictionary<string, object>>(line);
                string type = (string)message["type"];
                if (type == "state")
                {
                    state = message;
                    if (lastState == line)
                        return;
                    lastState = line;
                    if (!acknowledged)
                    {
                        acknowledged = true;
                        busy = false;
                    }

                    if (tab != "account")
                        Render();
                }

                if (type == "error")
                {
                    notice = Convert.ToString(message["message"]);
                    Render();
                }

                if (type == "link")
                {
                    string url = (string)message["url"];
                    if ((bool)message["open"])
                        Open(url);
                    else
                    {
                        Clipboard.SetText(url);
                        notice = "Ссылка скопирована.";
                    }
                }

                if (type == "done")
                {
                    busy = false;
                    Render();
                }
            }
            catch
            {
                notice = "Не удалось получить ответ Host.";
                Render();
            }
        }

        void ClosingApp(object sender, FormClosingEventArgs e)
        {
            if (closing)
                return;
            if (Flag("running") && e.CloseReason == CloseReason.UserClosing && MessageBox.Show(this, "Остановить сервер и выйти? Прогресс сохранён на компьютере.", "Завершить Showbase", MessageBoxButtons.YesNo) != DialogResult.Yes)
            {
                e.Cancel = true;
                return;
            }

            closing = true;
            tray.Visible = false;
            tray.Dispose();
            http.Dispose();
            if (broker != null && !broker.HasExited)
            {
                try
                {
                    broker.StandardInput.Close();
                    broker.WaitForExit(6000);
                }
                catch (InvalidOperationException)
                {
                }
            }
        }
    }
}
