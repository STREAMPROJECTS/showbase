﻿using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace Showbase
{
    static class Profile
    {
        public static readonly string Root = Path.GetFullPath(Path.Combine(Environment.GetEnvironmentVariable("SHOWBASE_PROFILE") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Showbase", "Alpha"), ReleaseInfo.Scope));
        public static string Hash(string value)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-", "").ToLowerInvariant();
        }
    }

    static class Entry
    {
        internal static readonly string InstanceSuffix = ReleaseInfo.Scope + (String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SHOWBASE_PROFILE")) ? "" : "." + Profile.Hash(Profile.Root.ToUpperInvariant()));
        internal static readonly string ShowSignal = "Local\\Showbase.Host.Show" + InstanceSuffix;
        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();
        [STAThread]
        static void Main()
        {
            SetProcessDPIAware();
            // csc builds carry no target framework, so .NET would offer only SSL3/TLS 1.0 and every HTTPS call to the site would fail.
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | (SecurityProtocolType)12288;
            bool first;
            using (var single = new Mutex(true, "Local\\Showbase.Host.Alpha" + InstanceSuffix, out first))
            {
                // A second launch (the desktop shortcut while Showbase sits in the tray) brings the open window
                // forward, as Steam does, instead of asking the organizer to look for the tray icon.
                if (!first)
                {
                    EventWaitHandle show;
                    if (EventWaitHandle.TryOpenExisting(ShowSignal, out show))
                        using (show) show.Set();
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try { using (var window = new HostWindow()) Application.Run(window); }
                finally { HostDesign.Dispose(); }
            }
        }
    }

    class ModuleArt : Control
    {
        Image Photo;
        readonly string gameTitle, category;
        readonly Color ticketColor;
        public ModuleArt(string title, string group, string version, string asset)
        {
            gameTitle = title;
            switch (asset)
            {
                case "lotomal.jpg": ticketColor = HostDesign.Peach; break;
                case "wheel.jpg": ticketColor = HostDesign.Orchid; break;
                case "poker.jpg": ticketColor = HostDesign.Paper; break;
                case "counter.jpg": ticketColor = HostDesign.Sky; break;
                default: ticketColor = HostDesign.Paper; break;
            }
            category = group;

            if (!String.IsNullOrEmpty(asset) && asset == Path.GetFileName(asset))
            {
                try
                {
                    using (var image = Image.FromFile(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "art", asset)))
                        Photo = new Bitmap(image);
                }
                catch (IOException)
                {
                }
                catch (ArgumentException)
                {
                }
                catch (OutOfMemoryException)
                {
                }
            }

            DoubleBuffered = true;
            // Without a full repaint a resized cover keeps strips drawn at the previous scale.
            ResizeRedraw = true;
            AccessibleRole = AccessibleRole.Graphic;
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
            g.Clear(ticketColor);
            if (Width < 2 || Height < 2) return;
            if (Photo != null && Width > 0 && Height > 0)
            {
                int width = Width;
                var scale = Math.Max((double)width / Photo.Width, (double)Height / Photo.Height);
                int sourceWidth = Math.Max(1, (int)(width / scale));
                int sourceHeight = Math.Max(1, (int)(Height / scale));
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(Photo, new Rectangle(0, 0, width, Height),
                    new Rectangle((Photo.Width-sourceWidth)/2, (Photo.Height-sourceHeight)/2, sourceWidth, sourceHeight), GraphicsUnit.Pixel);
            }
            using (var shade = new LinearGradientBrush(ClientRectangle, Color.FromArgb(10, 18, 15, 26), Color.FromArgb(226, 18, 15, 26), 90f))
                g.FillRectangle(shade, ClientRectangle);
            int pad = Math.Max(14, Height / 10);
            int titleHeight = Math.Min(Height / 3, (int)(58 * g.DpiX / 96));
            TextRenderer.DrawText(g, category, Font, new Rectangle(pad, Height-pad-titleHeight-Font.Height, Width-pad*2, Font.Height+2), Color.White,
                TextFormatFlags.Left | TextFormatFlags.NoPadding | TextFormatFlags.SingleLine);
            // GDI+ insets a string by about a sixth of its size; the title is pulled back to share the label's edge.
            int titleSize = (int)(titleHeight*.82), inset = titleSize/6;
            HostDesign.Title(g, gameTitle, new Rectangle(pad-inset, Height-pad-titleHeight, Width-pad*2+inset, titleHeight), titleSize, Color.White);
        }
    }

    sealed class TileButton : Button
    {
        bool hover, down;
        float lift, target;
        System.Windows.Forms.Timer motion;
        public bool Current;
        void Feedback()
        {
            target = down ? -1f : hover ? 1f : 0f;
            if (!SystemInformation.IsMenuAnimationEnabled || SystemInformation.HighContrast)
                lift = target = 0;
            else if (lift != target)
            {
                if (motion == null)
                {
                    motion = new System.Windows.Forms.Timer { Interval = 16 };
                    motion.Tick += delegate {
                        lift += (target - lift) * .38f;
                        if (Math.Abs(target - lift) < .035f) { lift = target; motion.Stop(); }
                        Invalidate();
                    };
                }
                motion.Start();
            }
            Invalidate();
        }
        protected override void Dispose(bool disposing)
        {
            if (disposing && motion != null) motion.Dispose();
            base.Dispose(disposing);
        }

        protected override void OnMouseEnter(EventArgs e)
        {
            hover = true;
            Feedback();
            base.OnMouseEnter(e);
        }

        protected override void OnMouseLeave(EventArgs e)
        {
            hover = down = false;
            Feedback();
            base.OnMouseLeave(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            down = true;
            Feedback();
            base.OnMouseDown(e);
        }

        protected override void OnMouseUp(MouseEventArgs e)
        {
            down = false;
            Feedback();
            base.OnMouseUp(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            if (SystemInformation.HighContrast)
            {
                base.OnPaint(e);
                return;
            }

            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            if (String.Equals(Tag, "home"))
            {
                g.Clear(HostWindow.Bg);
                HostDesign.Title(g, Text, ClientRectangle, (int)(18*g.DpiX/96), HostDesign.Paper);
                if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g,ClientRectangle);
                return;
            }
            bool tabButton = Tag is string;
            if (tabButton)
            {
                g.Clear(Parent == null ? HostWindow.Bg : Parent.BackColor);
                var color = Current ? HostDesign.TabColor((string)Tag) : hover ? Color.White : HostWindow.Muted;
                var bounds = Rectangle.Inflate(ClientRectangle,-6,-4);
                if (down) bounds.Offset(0,1);
                HostDesign.Title(g, Text, bounds, (int)(16*g.DpiX/96), color, true, true);
                if (Current)
                    using (var line = new SolidBrush(color))
                        g.FillRectangle(line, 9, Height-4, Width-18, Math.Max(2,(int)(3*g.DpiX/96)));
                if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g,bounds,color,HostWindow.Bg);
                return;
            }
            var rect = new Rectangle(0, 0, Width - 1, Height - 1);
            int pressInset = (int)Math.Round(Math.Max(0f, -lift) * 2);
            rect.Inflate(-pressInset, -pressInset);
            rect.Offset(0, 1 - (int)Math.Round(Math.Max(0f, lift)));
            rect.Height -= 2;
            int radius = Tag is string ? rect.Height : Math.Min(rect.Height, Math.Max(10, Height / 3));
            g.Clear(Parent == null ? HostWindow.Bg : Parent.BackColor);
            using (var path = new GraphicsPath())
            {
                path.AddArc(rect.Left, rect.Top, radius, radius, 180, 90);
                path.AddArc(rect.Right - radius, rect.Top, radius, radius, 270, 90);
                path.AddArc(rect.Right - radius, rect.Bottom - radius, radius, radius, 0, 90);
                path.AddArc(rect.Left, rect.Bottom - radius, radius, radius, 90, 90);
                path.CloseFigure();
                var fill = down && Enabled ? ControlPaint.Dark(BackColor, 0.08f) : hover && Enabled ? FlatAppearance.MouseOverBackColor : BackColor;
                using (var brush = new SolidBrush(fill))
                    g.FillPath(brush, path);
                if (Tag is string && !Current)
                    using (var outline = new Pen(hover ? HostWindow.Muted : Color.FromArgb(70,70,72)))
                        g.DrawPath(outline, path);
                if (Focused && ShowFocusCues)
                    using (var pen = new Pen(ForeColor, 3))
                        g.DrawPath(pen, path);
            }

            var textRect = Rectangle.Inflate(rect, -6, -1);
            var align = TextAlign == ContentAlignment.MiddleLeft ? TextFormatFlags.Left : TextFormatFlags.HorizontalCenter;
            if (align == TextFormatFlags.Left)
            {
                int inset = Padding.Left;
                if (Image != null)
                {
                    g.DrawImage(Image, inset, (Height-Image.Height)/2, Image.Width, Image.Height);
                    inset += Image.Width + 6;
                }
                textRect.X += inset;
                textRect.Width -= inset;
            }
            TextRenderer.DrawText(g, Text, Font, textRect, Enabled ? ForeColor : SystemColors.GrayText, align | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.VerticalCenter);
        }
    }

    partial class HostWindow : Form
    {
        internal static readonly Color Bg = Color.FromArgb(25,25,23), Paper = Color.FromArgb(244, 244, 245), Accent = Color.FromArgb(255, 149, 126);
        internal static readonly Color Side = Color.FromArgb(35,35,32), Card = Color.FromArgb(54,54,50), Ink = Paper, Muted = Color.FromArgb(170, 170, 180), DetailText = Ink;
        readonly WorkspacePanel body = new WorkspacePanel();
        readonly FlowLayoutPanel nav = new FlowLayoutPanel(), shelf = new FlowLayoutPanel();
        readonly Panel rail = new Panel();
        readonly TextBox search;
        readonly NotifyIcon tray = new NotifyIcon();
        readonly JavaScriptSerializer json = new JavaScriptSerializer
        {
            MaxJsonLength = 256 * 1024
        };
        internal static readonly Color Subtitle = Color.FromArgb(190, 192, 190);
        readonly List<Image> navImages = new List<Image>();
        readonly List<Button> navigation = new List<Button>();
        readonly List<string> history = new List<string>
        {
            "library"
        };
        int historyIndex, originGeneration;
        readonly float dpiScale;
        Button profileNav;
        HttpClient http;
        CookieContainer cookies;
        Uri sessionOrigin;
        StreamWriter brokerInput;
        DateTime restoreAfter = DateTime.MinValue;
        bool twitchLinked, discovery, streamLoading, updating, restoreStarted, presenceLive, discoveryAsked;
        readonly HttpClient images = new HttpClient(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false })
        {
            MaxResponseContentBufferSize = 512 * 1024,
            Timeout = TimeSpan.FromSeconds(5)
        };
        string accountId = "", streamStatus = "", updateStatus = "";
        DateTime lastPresenceRefresh = DateTime.MinValue, lastStreamsCheck = DateTime.MinValue;
        int presenceIssued, presenceHandled;
        bool loggingOut;
        TcpListener attempt;
        EventWaitHandle showSignal;
        RegisteredWaitHandle showWait;
        readonly System.Windows.Forms.Timer presenceTimer = new System.Windows.Forms.Timer
        {
            Interval = 30000
        };
        Dictionary<string, object>[] streams = new Dictionary<string, object>[0];
        const string PublicSite = ReleaseInfo.Site;
        static readonly bool LotomalLab = ReleaseInfo.Scope == "lotomal-lab";
        // The closed Lotomal field build keeps its protected relay; the supervisor enforces it.
        static readonly bool LotomalField = ReleaseInfo.Scope.StartsWith("lotomal-field-", StringComparison.Ordinal);
        bool cloudAccount;
        static bool LocalAuthFixture
        {
            get
            {
                return !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SHOWBASE_PROFILE")) && Environment.GetEnvironmentVariable("SHOWBASE_LOCAL_AUTH_TEST") == "1";
            }
        }

        Uri web
        {
            get
            {
                return !LotomalLab && (Flag("publicPilot") || cloudAccount) ? new Uri(PublicSite) : PlatformOrigin();
            }
        }

        Uri discoveryOrigin
        {
            get
            {
                return (LocalAuthFixture || LotomalLab) && !Flag("publicPilot") ? PlatformOrigin() : new Uri(PublicSite);
            }
        }

        static Uri PlatformOrigin()
        {
            int port;
            var configured = Environment.GetEnvironmentVariable("SHOWBASE_PLATFORM_PORT");
            if (!Int32.TryParse(configured, out port) || port < 1 || port > 65535)
                port = LotomalLab ? 4386 : 4380;
            return new Uri("http://127.0.0.1:" + port);
        }

        Process broker;
        Dictionary<string, object> state = new Dictionary<string, object>();
        string tab = "library", lastState = "", notice = "";
        bool busy = true, closing = false, acknowledged = false, brokerStopped;
        readonly Dictionary<string, Image> shelfArt = new Dictionary<string, Image>();
        readonly HashSet<string> entitlements = new HashSet<string>();
        bool acquired
        {
            get
            {
                return entitlements.Contains(Value("gameId"));
            }
        }

        string displayName = "", storeSelection = "";
        bool showRoomCode, moreLobbyActions;
        string selectedParticipant = "";
        readonly Queue<string> events = new Queue<string>();
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            DarkChrome.Caption(Handle);
        }

        public HostWindow()
        {
            Text = "Showbase Host · " + Updates.Current + (ReleaseInfo.Scope.Length == 0 ? "" : " · Preview");
            Name = "ShowbaseHost";
            AccessibleName = "Showbase Host";
            StartPosition = FormStartPosition.CenterScreen;
            using (var graphics = CreateGraphics())
                dpiScale = graphics.DpiX / 96;
            Font = new Font(HostDesign.TextFace, 10);
            AutoScaleMode = AutoScaleMode.None;
            var area = Screen.FromControl(this).WorkingArea;
            ClientSize = new Size(Math.Min(D(1150), area.Width - D(22)), Math.Min(D(715), area.Height - D(44)));
            MinimumSize = new Size(D(820), D(510));
            BackColor = Bg;
            ForeColor = Ink;
            cloudAccount = File.Exists(SessionFile);
            ResetClient(web);
            using (var resource = typeof(HostWindow).Assembly.GetManifestResourceStream("navigation.png"))
            using (var atlas = new Bitmap(resource))
            {
                for (int column=0; column < atlas.Width/atlas.Height; column++)
                {
                    var image = new Bitmap(D(17), D(17));
                    using (var paint = Graphics.FromImage(image))
                        paint.DrawImage(atlas, new Rectangle(0,0,image.Width,image.Height),
                            new Rectangle(column*atlas.Height,0,atlas.Height,atlas.Height),GraphicsUnit.Pixel);
                    navImages.Add(image);
                }
            }
            var top = new TableLayoutPanel
            {
                Dock = DockStyle.Top,
                Height = D(68),
                ColumnCount = 3, RowCount = 1,
                BackColor = Bg,
                Padding = new Padding(D(12), 0, D(8), 0),
                AutoScroll = true
            };
            top.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            top.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            top.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            var leading = new FlowLayoutPanel {AutoSize = true, WrapContents = false, Margin = Padding.Empty, Anchor = AnchorStyles.Left};
            top.Controls.Add(leading, 0, 0);
            var brand = new PictureBox
            {
                Width = D(36),
                Height = D(36),
                SizeMode = PictureBoxSizeMode.Zoom,
                Image = Icon.ExtractAssociatedIcon(Application.ExecutablePath).ToBitmap(),
                Margin = new Padding(0, D(4), 0, 0)
            };
            leading.Controls.Add(brand);
            var logo = Button("Showbase", 130, delegate { Jump("home"); });
            logo.Tag = "home";
            logo.AccessibleName = "Showbase — главная";
            navigation.Add(logo);
            leading.Controls.Add(logo);
            nav.AutoSize = true;
            nav.WrapContents = false;
            nav.Margin = Padding.Empty;
            Navigation("store", "Магазин");
            Navigation("library", "Библиотека");
            Navigation("streams", "Эфиры");
            Navigation("lobby", "Лобби");
            Navigation("account", "Аккаунт");
            profileNav = navigation[navigation.Count - 1];
            nav.Controls.Remove(profileNav);
            nav.Anchor = AnchorStyles.None;
            top.Controls.Add(nav, 1, 0);
            profileNav.Anchor = AnchorStyles.Right;
            top.Controls.Add(profileNav, 2, 0);
            rail.Dock = DockStyle.Left;
            rail.Width = D(228);
            rail.BackColor = Side;
            rail.Padding = new Padding(D(14), D(20), D(14), D(8));
            var searchBlock = new Panel
            {
                Dock = DockStyle.Top,
                Height = D(64)
            };
            var shelfTitle = new Label
            {
                Text = "Поиск игр",
                Dock = DockStyle.Top,
                Height = D(29),
                ForeColor = Muted,
                Font = new Font(HostDesign.TextFace, 10)
            };
            var searchBar = new ToolStrip {
                Dock = DockStyle.Bottom, Height = D(36), AutoSize = false, BackColor = Card,
                GripStyle = ToolStripGripStyle.Hidden, CanOverflow = false, TabStop = true,
                Padding = new Padding(D(10), 0, D(10), 0), RenderMode = ToolStripRenderMode.System
            };
            var searchItem = new ToolStripTextBox {
                AutoSize = false, Width = D(174), Name = "ShelfFilter", Font = Font, AccessibleName = "Поиск игр",
                ForeColor = Ink, BackColor = Card, BorderStyle = BorderStyle.None, MaxLength = 80,
                Margin = Padding.Empty
            };
            search = searchItem.TextBox;
            search.Name = "GameSearch";
            search.AccessibleName = "Поиск игр";
            if (SystemInformation.HighContrast)
            {
                searchItem.BackColor = searchBar.BackColor = SystemColors.Window;
                searchItem.ForeColor = SystemColors.WindowText;
            }
            searchBar.Items.Add(searchItem);
            searchBar.Paint += delegate(object sender, PaintEventArgs args) {
                var rect = searchBar.ClientRectangle;
                using (var edge = new Pen(search.Focused ? Accent : Muted, search.Focused ? D(2) : 1))
                    args.Graphics.DrawLine(edge, 0, rect.Height-2, rect.Width, rect.Height-2);
            };
            search.Enter += delegate { searchBar.Invalidate(); };
            search.Leave += delegate { searchBar.Invalidate(); };
            searchBar.MouseDown += delegate { search.Focus(); };
            searchBlock.Controls.Add(searchBar);
            searchBlock.Controls.Add(shelfTitle);
            shelf.Dock = DockStyle.Fill;
            shelf.FlowDirection = FlowDirection.TopDown;
            shelf.WrapContents = false;
            shelf.AutoScroll = true;
            search.TextChanged += delegate
            {
                PopulateShelf();
            };
            rail.Controls.Add(shelf);
            rail.Controls.Add(searchBlock);
            body.Dock = DockStyle.Fill;
            body.AutoScroll = true;
            DarkChrome.Scrollbars(body);
            DarkChrome.Scrollbars(shelf);
            body.FlowDirection = FlowDirection.TopDown;
            body.WrapContents = false;
            body.Padding = new Padding(D(24), D(14), D(16), D(12));
            body.BackColor = Bg;
            var bottom = new FlowLayoutPanel
            {
                Dock = DockStyle.Bottom,
                BackColor = Side,
                Height = D(46),
                Padding = new Padding(D(12), 0, 0, 0),
                WrapContents = false
            };
            foreach (var pair in new[]
            {
                new[]
                {
                    "downloads",
                    "Загрузки"
                },
                new[]
                {
                    "settings",
                    "Настройки"
                }
            }

            )
            {
                var key = pair[0];
                var btn = Button(pair[1], 138, delegate
                {
                    Jump(key);
                });
                btn.Image = navImages[key == "downloads" ? 7 : 8];
                btn.TextAlign = ContentAlignment.MiddleLeft;
                btn.Tag = key;
                bottom.Controls.Add(btn);
                navigation.Add(btn);
            }

            Controls.Add(body);
            Controls.Add(rail);
            Controls.Add(bottom);
            Controls.Add(top);
            body.SizeChanged += delegate
            {
                if (IsHandleCreated && !closing)
                    ResizeContent();
            };
            presenceTimer.Tick += delegate
            {
                Presence(true);
                AutoUpdate();
                AskForRounds();
                if (restoreAfter != DateTime.MinValue && !loggingOut)
                    RestoreOnce();
                if (Visible && tab == "streams" && DateTime.UtcNow >= lastStreamsCheck.AddSeconds(60))
                    LoadStreams();
            };
            presenceTimer.Start();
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
            // A minimized window stays on the taskbar: hiding it made a double click on the
            // taskbar button send Showbase to the hidden tray icons.
            Shown += delegate
            {
                Event("Открыт Showbase Host");
                Render();
                // Starting takes the thread of the window for a second. A timer message comes after every drawing one,
                // so the splash is whole on the screen by then.
                var start = new System.Windows.Forms.Timer { Interval = 40 };
                start.Tick += delegate
                {
                    start.Stop();
                    start.Dispose();
                    if (closing) return;
                    StartShell();
                    StartBroker();
                };
                start.Start();
                // Check for a new version right after launch, before the organizer starts a lobby.
                var firstCheck = new System.Windows.Forms.Timer { Interval = 3000 };
                firstCheck.Tick += delegate
                {
                    firstCheck.Stop();
                    firstCheck.Dispose();
                    AutoUpdate();
                };
                firstCheck.Start();
            };
            FormClosing += ClosingApp;
            // Coming back to the window checks for a new version, as Steam does when it is opened.
            Activated += delegate
            {
                UpdateOnOpen();
            };
            showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, Entry.ShowSignal);
            showWait = ThreadPool.RegisterWaitForSingleObject(showSignal, delegate
            {
                if (!closing && IsHandleCreated)
                    BeginInvoke((MethodInvoker)Restore);
            }, null, -1, false);
            if (ShellAvailable())
                CreateShell();
            // Asking for the resolution above has already created the window, 300 × 300 in the middle of the screen,
            // and it grew from there to the right and down, past the edges.
            CenterToScreen();
        }

        void Restore()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
            UpdateOnOpen();
            if (tab == "streams" && DateTime.UtcNow >= lastStreamsCheck.AddSeconds(60))
                LoadStreams();
        }

        void Navigation(string key, string label)
        {
            var b = Button(label, label == "Библиотека" ? 131 : 108, delegate
            {
                Jump(key);
            });
            int index = Array.IndexOf(new[]{"store","library","streams","lobby","account"}, key);
            b.Image = navImages[2+index];
            b.TextAlign = ContentAlignment.MiddleLeft;
            b.Padding = new Padding(D(5),0,0,0);
            b.Tag = key;
            b.Height = D(48);
            b.Margin = new Padding(0,0,D(8),0);
            nav.Controls.Add(b);
            navigation.Add(b);
        }

        Button Button(string label, int width, Action action, bool primary = false)
        {
            var b = new TileButton
            {
                Text = label,
                AccessibleName = label,
                Width = D(width),
                Height = D(36),
                FlatStyle = FlatStyle.Flat,
                BackColor = primary ? Accent : Card,
                ForeColor = primary ? Bg : Ink,
                Cursor = Cursors.Hand,
                TextAlign = ContentAlignment.MiddleCenter,
                Margin = new Padding(0, 3, 8, 3),
                UseVisualStyleBackColor = false
            };
            b.FlatAppearance.BorderSize = 0;
            b.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(255, 180, 158) : Color.FromArgb(59, 59, 66);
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
                return Math.Max(D(210), body.ClientSize.Width - body.Padding.Horizontal - SystemInformation.VerticalScrollBarWidth - D(5));
            }
        }

        Label Line(string text, int size, int height, Color color, bool bold = false)
        {
            var l = new Label
            {
                Text = text,
                Width = Span,
                Height = D(height),
                TextAlign = ContentAlignment.MiddleLeft,
                Font = new Font(HostDesign.TextFace, size, bold ? FontStyle.Bold : FontStyle.Regular),
                ForeColor = color,
                Margin = new Padding(0, 0, 0, 4)
            };
            body.Controls.Add(l);
            return l;
        }

        void Head(string title, string text)
        {
            body.Controls.Add(new SectionHeader(title, text, false) {
                Width = Span, Height = D(text.Length == 0 ? 54 : 80), Margin = new Padding(0, 0, 0, D(12))
            });
        }

        Dictionary<string, object> CatalogItem(string id)
        {
            object rows;
            if (state.TryGetValue("catalog", out rows))
                foreach (var entry in (System.Collections.IEnumerable)rows)
                {
                    var item = entry as Dictionary<string, object>;
                    if (FieldValue(item, "id") == id)
                        return item;
                }

            return null;
        }

        string CoverAsset(Dictionary<string, object> game)
        {
            var match = Regex.Match(FieldValue(game, "cover"), @"\A/art/([a-z0-9_-]+)\.webp\z");
            return match.Success ? match.Groups[1].Value + ".jpg" : "";
        }

        Image ShelfImage(string asset)
        {
            Image thumbnail;
            if (asset.Length == 0) return null;
            if (!shelfArt.TryGetValue(asset, out thumbnail))
            {
                var path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "art", asset);
                if (File.Exists(path))
                    using (var photo = Image.FromFile(path))
                    {
                        int side = Math.Min(photo.Width, photo.Height);
                        thumbnail = new Bitmap(D(26), D(26));
                        using (var graphics = Graphics.FromImage(thumbnail))
                            graphics.DrawImage(photo, new Rectangle(0, 0, thumbnail.Width, thumbnail.Height),
                                new Rectangle((photo.Width-side)/2, (photo.Height-side)/2, side, side), GraphicsUnit.Pixel);
                    }
                shelfArt[asset] = thumbnail;
            }
            return thumbnail;
        }

        void GameInfo(string id)
        {
            storeSelection = id;
            Jump("game");
        }

        void Hero()
        {
            if (Value("gameId").Length == 0)
                return;
            body.Controls.Add(new ModuleArt(Value("gameTitle"), Value("category"), Value("version"), Value("art")) { Width = Span, Height = D(210), Margin = new Padding(0, D(6), 0, D(12)), AccessibleName = Value("gameTitle") });
        }

        int D(int pixels)
        {
            return (int)Math.Round(pixels * dpiScale);
        }

        void ResizeContent()
        {
            int gutter = body.GroupActions ? Math.Max(D(36), (body.ClientSize.Width - D(1040))/2) : D(24);
            if (body.Padding.Left != gutter) body.Padding = new Padding(gutter,D(14),gutter,D(18));
            foreach (Control c in body.Controls)
            {
                if (body.GroupActions && !(c is SectionHeader) && !(c is ComboBox)) c.BackColor = Side;
                if (c is Label || c is FlowLayoutPanel || c is ModuleArt || c is SectionHeader || c is CheckBox)
                    c.Width = Span;
            }
            body.Invalidate();
        }

        void PopulateShelf()
        {
            shelf.SuspendLayout();
            while (shelf.Controls.Count > 0)
                shelf.Controls[0].Dispose();
            object value;
            if (state.TryGetValue(tab == "store" && state.ContainsKey("catalog") ? "catalog" : "games", out value))
                foreach (var entry in (System.Collections.IEnumerable)value)
                {
                    var game = entry as Dictionary<string, object>;
                    string title = FieldValue(game, "title"), id = FieldValue(game, "id");
                    if (title.IndexOf(search.Text.Trim(), StringComparison.CurrentCultureIgnoreCase) < 0)
                        continue;
                    var btn = Button(title, 192, delegate
                    {
                        if (tab == "store")
                        {
                            storeSelection = id;
                            if ((FieldValue(game, "status") == "available" || id == "lotomal") && !Flag("running") && id != Value("gameId"))
                                Send(new { cmd = "select", value = id });
                            else
                                Render();
                        }
                        else if (id != Value("gameId"))
                            Send(new { cmd = "select", value = id });
                    });
                    btn.Image = ShelfImage(CoverAsset(CatalogItem(id)));
                    btn.TextAlign = ContentAlignment.MiddleLeft;
                    btn.Padding = new Padding(D(12), 0, 0, 0);
                    btn.Margin = new Padding(0, D(4), 0, 0);
                    btn.ForeColor = id == (tab == "store" && storeSelection != "" ? storeSelection : Value("gameId")) ? Accent : Ink;
                    btn.BackColor = btn.ForeColor == Accent ? Card : Side;
                    btn.Enabled = id == Value("gameId") || FieldValue(game, "status") == "development" || FieldValue(game, "status") == "soon" || (!busy && !Flag("running"));
                    shelf.Controls.Add(btn);
                }

            if (shelf.Controls.Count == 0)
                shelf.Controls.Add(new Label { Text = acknowledged ? "Игры не найдены" : "Загрузка…", Width = D(185), ForeColor = Muted, Margin = new Padding(0, D(14), 0, 0) });
            shelf.ResumeLayout();
        }

        static string FieldValue(Dictionary<string, object> fields, string key)
        {
            object val;
            return fields != null && fields.TryGetValue(key, out val) ? Convert.ToString(val) : "";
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

        void Jump(string key)
        {
            if (key == tab)
                return;
            history.RemoveRange(historyIndex + 1, history.Count - historyIndex - 1);
            history.Add(key);
            historyIndex++;
            Navigate(key);
        }

        void Travel(int delta)
        {
            var next = historyIndex + delta;
            if (next < 0 || next >= history.Count)
                return;
            historyIndex = next;
            Navigate(history[next]);
        }

        void Navigate(string key)
        {
            tab = key;
            notice = "";
            body.AutoScrollPosition = Point.Empty;
            Render();
            if (key == "streams")
                LoadStreams();
        }

        protected override bool ProcessCmdKey(ref System.Windows.Forms.Message message, Keys key)
        {
            if (shell != null)
                return base.ProcessCmdKey(ref message, key);
            if (key == (Keys.Control | Keys.F))
            {
                if (tab != "store" && tab != "library") Jump("library");
                search.Focus();
                search.SelectAll();
                return true;
            }
            if (key == (Keys.Alt | Keys.Left))
            {
                Travel(-1);
                return true;
            }

            if (key == (Keys.Alt | Keys.Right))
            {
                Travel(1);
                return true;
            }

            return base.ProcessCmdKey(ref message, key);
        }

        Button InstallAction()
        {
            bool localPackage = Value("gameId") == "lotomal" && FieldValue(CatalogItem("lotomal"), "status") != "available";
            if (!localPackage)
                return Cmd("Установить " + Value("gameTitle"), 210, "install", acknowledged && !Flag("running"), true);
            var choose = Button("Установить из файла", 210, delegate {
                using (var picker = new OpenFileDialog { Filter = "Пакет Showbase (*.showbase)|*.showbase", CheckFileExists = true })
                    if (picker.ShowDialog(this) == DialogResult.OK)
                        Send(new { cmd = "install", value = picker.FileName });
            }, true);
            choose.Enabled = acknowledged && !busy && !Flag("running");
            return choose;
        }

        Button ModuleRelease()
        {
            const string releases = "https://github.com/STREAMPROJECTS/showbase/releases";
            // Untagged trial builds can still open the first published Lotomal package.
            string tag = ReleaseInfo.Build.StartsWith("release", StringComparison.Ordinal) ? "v" + ReleaseInfo.Version
                : Value("version") == "0.1.1" ? "v0.4.0" : "";
            return Button(tag.Length == 0 ? "Выпуски Showbase" : "Выпуск игры", 165, delegate {
                Process.Start(new ProcessStartInfo(tag.Length == 0 ? releases : releases + "/tag/" + tag) { UseShellExecute = true });
            });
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

        Button OriginalScreen(string title, string role, bool open, int width)
        {
            return Button(title, width, delegate { Send(new { cmd = "original-lotomal", role = role, open = open }); });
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
            if (shell != null)
            {
                PushState();
                return;
            }
            var oldScroll = -body.AutoScrollPosition.Y;
            var focused = body.ContainsFocus && ActiveControl != null ? ActiveControl.AccessibleName : null;
            body.SuspendLayout();
            body.GroupActions = tab == "account" || tab == "events" || tab == "streams" || tab == "downloads" || tab == "settings" || tab == "participants";
            rail.Visible = tab == "store" || tab == "library";
            if (rail.Visible && !search.Focused)
                PopulateShelf();
            profileNav.Text = accountId.Length > 0 ? "Профиль" : "Аккаунт";
            while (body.Controls.Count > 0)
            {
                var c = body.Controls[0];
                body.Controls.RemoveAt(0);
                c.Dispose();
            }

            foreach (var item in navigation)
            {
                bool on = (string)item.Tag == tab;
                ((TileButton)item).Current = on;
                item.BackColor = on ? HostDesign.TabColor(tab) : Side;
                item.ForeColor = on ? HostDesign.Dark : Ink;
                item.FlatAppearance.MouseOverBackColor = on ? Color.White : Card;
            }

            if (tab == "home")
            {
                Head("Главная", "");
                if (!acknowledged)
                    Line(brokerStopped ? "Связь с Host потеряна. Откройте клиент заново." : "Загружаем библиотеку…", 11, 34, Muted);
                else
                {
                    Hero();
                    Line(Flag("running") ? "Игра идёт" : Flag("recover") ? "Сохранённое лобби" : "Выбранная игра", 14, 34, Ink, true);
                    Line(Value("summary"), 11, 64, Muted);
                    if (Flag("running"))
                        Row(Button("Управление лобби", 190, delegate { Jump("lobby"); }, true));
                    else if (Flag("installed"))
                        Row(Cmd(Flag("recover") ? "Продолжить лобби" : "Создать лобби", 190, Flag("recover") ? "recover" : "start", true, true));
                    else
                        Row(InstallAction());
                }
            }
            else if (tab == "library")
            {
                if (LotomalLab && acknowledged && Value("gameId") == "lotomal")
                {
                    Line("Оригинальный Lotomal · локальная проверка", 14, 34, Ink, true);
                    Row(OriginalScreen("Открыть Lotomal", "owner", true, 180), OriginalScreen("Игрок 1", "player1", true, 115), OriginalScreen("Игрок 2", "player2", true, 115));
                    Row(OriginalScreen("Пригласить игрока", "next-player", false, 180), OriginalScreen("Темы игры", "appearance", true, 145));
                    var seat = new NumericUpDown { Minimum = 1, Maximum = 999, Value = 1, Width = D(80), AccessibleName = "Номер места игрока", BackColor = Card, ForeColor = Ink, BorderStyle = BorderStyle.FixedSingle };
                    body.Controls.Add(seat);
                    Row(Button("Вернуть игрока по месту", 218, delegate { Send(new { cmd = "original-lotomal", role = "player" + ((int)seat.Value).ToString(), open = false }); }));
                    Row(OriginalScreen("Панель ведущего", "operator", true, 180), OriginalScreen("Ссылка OBS", "overlay", false, 145));
                    Line("Версия " + Value("version") + " · прежние комнаты", 12, 32, Muted);
                }
                Hero();
                if (!acknowledged)
                    Line(brokerStopped ? "Связь с Host потеряна. Откройте клиент заново." : "Загружаем библиотеку…", 11, 34, Muted);
                else
                {
                    bool installed = Flag("installed");
                    if (!installed && Value("gameId") == "lotomal")
                        Row(InstallAction(), ModuleRelease());
                    else if (!installed)
                        Row(InstallAction());
                    else if (Flag("running"))
                        Row(Button("Управление лобби", 195, delegate { Jump("lobby"); }, true));
                    else
                        Row(Cmd(Flag("recover") ? "Продолжить лобби" : "Создать лобби", 200, Flag("recover") ? "recover" : "start", true, true));
                    Line(installed ? "Установлено на этом компьютере" : "Требуется установка", 10, 27, Muted);
                    Line("Об игре", 16, 36, Ink, true);
                    Line(Value("summary"), 11, 44, Muted);
                    if (installed)
                    {
                        var files = Button("Управление файлами", 190, delegate { storeSelection = Value("gameId"); Jump("store"); });
                        if (Value("gameId") == "lotomal") Row(files, ModuleRelease());
                        else Row(files);
                    }
                }
            }
            else if (tab == "game")
            {
                var item = CatalogItem(storeSelection);
                if (item == null)
                    Head("Игра недоступна", "Обновите каталог в магазине.");
                else
                {
                    var title = FieldValue(item, "title");
                    var version = FieldValue(item, "version");
                    body.Controls.Add(new ModuleArt(title, FieldValue(item, "category"), version, CoverAsset(item))
                        { Width = Span, Height = D(174), AccessibleName = title });
                    Head("Об игре", FieldValue(item, "tagline"));
                    Line(FieldValue(item, "description"), 11, 72, Ink);
                    Line(FieldValue(item, "developer") + "   /   " + FieldValue(item, "players"), 10, 32, Muted);
                    bool selected = Value("gameId") == storeSelection;
                    if (selected && Flag("installed"))
                        Row(Button("Открыть библиотеку", 200, delegate { Jump("library"); }, true));
                    else
                        Row(Button("Открыть магазин", 176, delegate { Jump("store"); }));
                }
            }
            else if (tab == "store")
            {
                Head("Магазин", "");
                var listing = CatalogItem(storeSelection.Length == 0 ? Value("gameId") : storeSelection);
                if (listing != null && (FieldValue(listing, "status") != "available" || FieldValue(listing,"id") != Value("gameId")))
                {
                    var title = FieldValue(listing, "title");
                    string art = CoverAsset(listing);
                    body.Controls.Add(new ModuleArt(title, FieldValue(listing, "category"), "", art) { Width = Span, Height = D(148), AccessibleName = title });
                    Line(FieldValue(listing, "status") == "available" ? "Доступно" : FieldValue(listing, "status") == "development" ? (FieldValue(listing, "id") == "lotomal" ? "Локально в Host" : "В разработке") : "Скоро", 14, 38, DetailText, true);
                    Line(FieldValue(listing, "description"), 11, 78, Ink);
                    if (Value("gameId") == "lotomal" && FieldValue(listing, "id") == "lotomal" && !Flag("running"))
                    {
                        if (Flag("installed"))
                            Row(Button("В библиотеку", 165, delegate { Jump("library"); }), Cmd("Удалить игру", 155, "remove", true));
                        else
                            Row(InstallAction());
                    }
                    Line(FieldValue(listing, "developer") + "   /   " + FieldValue(listing, "players"), 11, 37, Muted);
                }
                else
                {
                    Hero();
                    Line("Об игре", 16, 34, Ink, true);
                    Line(Value("summary"), 11, 70, Muted);
                    if (Flag("installed"))
                    {
                        Line("Установлена версия " + Value("version"), 10, 30, Accent);
                        Row(Button("В библиотеку", 135, delegate
                        {
                            Jump("library");
                        }, true), Cmd("Проверить пакет", 146, "install", !Flag("running")), Button("Удалить игру", 145, delegate
                        {
                            if (!Flag("running") && MessageBox.Show(this, "Удалить игру с компьютера? Сохранённые лобби останутся.", "Showbase", MessageBoxButtons.YesNo) == DialogResult.Yes)
                                Send("remove");
                        }));
                    }
                    else
                        Row(InstallAction());
                    if (accountId != "" && !acquired)
                        Row(Button("Добавить в аккаунт", 179, async delegate
                        {
                            await Acquire(Value("gameId"));
                        }));
                }
            }
            else if (tab == "lobby")
            {
                string gameName = Value("gameTitle");
                string lobbyTitle = gameName.Length == 0 ? "Лобби" : "Лобби · " + gameName;
                if (!acknowledged)
                    Head("Лобби", brokerStopped ? "Связь с Host потеряна. Откройте клиент заново." : "Открываем библиотеку…");
                else if (!Flag("running"))
                {
                    Head(lobbyTitle, Flag("recover") ? "Есть сохранённое лобби" : "Лобби ещё не создано");
                    if (!Flag("installed"))
                    {
                        Line("Установите игру, чтобы провести первый раунд.", 11, 34, Ink);
                        Row(InstallAction());
                    }
                    else if (Flag("recover"))
                        Row(Cmd("Продолжить лобби", 175, "recover", true, true), Cmd("Создать новое", 155, "start", true));
                    else
                        Row(Cmd("Создать лобби", 165, "start", true, true));
                }
                else
                {
                    Head(lobbyTitle, !Flag("publicPilot") ? "В эту комнату можно войти только с этого компьютера." :
                        Flag("online") ? "Лобби открыто для приглашённых игроков" : "Лобби открыто локально. Подключение игроков недоступно.");
                    Row(Link("Открыть экран ведущего", "local_owner", true, 216, true),
                        Flag("publicPilot") ? Link("Скопировать ссылку игрока", "player", false, 225) : Link("Открыть экран игрока", "player", true, 202));
                    if (!Flag("guestOpen"))
                        Line("Приглашение действует 5 минут и подходит одному игроку.", 10, 28, Muted);
                    if (Flag("guestOpen"))
                    {
                        Row(Button(showRoomCode ? "Скрыть код" : "Показать код", 140, delegate { showRoomCode = !showRoomCode; Render(); }),
                            Button("Участники", 140, delegate { Jump("participants"); }));
                        if (showRoomCode) Line(Value("code"), 20, 42, Ink, true);
                    }
                    else Row(Button("Участники", 140, delegate { Jump("participants"); }));
                    if (Flag("publicPilot"))
                    {
                        if (!Flag("online"))
                            Line("Ожидаем привязки устройства или восстановления связи.", 10, 30, Muted);
                        bool revoke = Flag("online");
                        Row(Button(revoke ? "Отозвать доступ" : "Разрешить устройство", 190, async delegate
                        {
                            if (accountId == "")
                            {
                                Jump("account");
                                return;
                            }

                            if (revoke && MessageBox.Show(this, "Отключить игроков и отозвать доступ этой комнаты?", "Showbase", MessageBoxButtons.YesNo) != DialogResult.Yes)
                                return;
                            await DeviceAccess(revoke);
                        }));
                    }

                    Row(Button(moreLobbyActions ? "Свернуть" : "Ещё действия", 150, delegate { moreLobbyActions = !moreLobbyActions; Render(); }));
                    if (moreLobbyActions)
                    {
                        // Lotomal has no spectators in the room: its audience watches the stream.
                        if (Value("gameId") != "lotomal")
                            Row(Link("Ссылка зрителю", "spectator", false, 160));
                        Row(Link("Ссылка оператору", "admin", false, 174),
                            Flag("publicPilot") ? Link("Открыть как игрок", "player", true, 174) : Link("Скопировать ссылку игрока", "player", false, 225));
                        // «Своя игра» has no OBS scene: the streamer captures the showman's table.
                        if (Value("gameId") != "quiz-board")
                            Row(Link("Ссылка для OBS", "local_overlay", false, 170), Link("Открыть экран OBS", "local_overlay", true, 180));
                        if (Flag("publicPilot"))
                            Row(Button("Устройства на сайте", 190, delegate { Open(new Uri(new Uri(PublicSite), "/#profile").AbsoluteUri); }));
                        Row(Button("Остановить лобби", 168, delegate
                        {
                            if (MessageBox.Show(this, "Остановить лобби и сохранить игру?", "Showbase", MessageBoxButtons.YesNo) == DialogResult.Yes)
                                Send("stop");
                        }));
                    }
                }
            }
            else if (tab == "settings")
            {
                Head("Настройки", "Подключение игроков и хранение комнат на компьютере.");
                Line("Host " + ReleaseInfo.Version + " · " + ReleaseInfo.Build, 10, 42, Muted);
                var publicPilot = new DarkCheckBox
                {
                    Text = "Публичный пилот Showbase",
                    Checked = Flag("publicPilot"),
                    Enabled = !LotomalLab && Value("gameId") != "lotomal" && !Flag("running") && !busy,
                    Width = Span,
                    Height = 34
                };
                publicPilot.CheckedChanged += delegate
                {
                    if (!publicPilot.Checked)
                        Presence(false);
                    CancelAttempt();
                    Send(new { cmd = "public-pilot", value = publicPilot.Checked });
                };
                body.Controls.Add(publicPilot);
                Line("Для первой публичной комнаты войдите в аккаунт Showbase, создайте лобби и нажмите «Разрешить устройство».", 10, 44, Muted);
                Line("Подключение игроков", 15, 38, Ink, true);
                // One way to play: players connect straight to this computer (ADR 0030).
                Line(LotomalField ? "Через сервер Showbase (закрытый пилот)." : "Напрямую к этому компьютеру. Сайт Showbase только знакомит игроков с Host, игра идёт между ними и этим компьютером.", 10, 54, Muted);
                var guests = new DarkCheckBox
                {
                    Text = "Разрешить вход по коду в новые лобби",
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
                var list = new DarkCheckBox
                {
                    Text = "Показывать лобби в открытом списке",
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
                Row(Button("Загрузки и обновления", 208, delegate
                {
                    Jump("downloads");
                }));
                Storage();
                if (!Flag("running"))
                    Row(Button("Экспорт результатов Lotomal", 255, delegate {
                        using (var save = new SaveFileDialog {Filter="Архив результатов (*.jsonl)|*.jsonl", FileName="Showbase-results-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+".jsonl"})
                            if (save.ShowDialog(this)==DialogResult.OK) Send(new {cmd="export-results", value=save.FileName});
                    }));
                DesktopOptions();
            }
            else if (tab == "downloads")
            {
                Head("Загрузки", "");
                if (ReleaseInfo.Scope.Length != 0)
                {
                    Line("Preview · " + PublicSite, 15, 43, Ink, true);
                    Line("Следующую тестовую сборку устанавливает организатор.", 11, 38, Muted);
                    return;
                }
                Line("Showbase Host", 18, 43, Ink, true);
                Line("Установлена версия " + Updates.Current, 12, 33, Muted);
                Line(updating ? updateStatus : "Активных загрузок нет", 14, 44, DetailText, true);
                var updateButton = Button("Проверить обновления", 185, async delegate
                {
                    try
                    {
                        if (updating)
                            return;
                        updating = true;
                        updateStatus = "Проверяем выпуск…";
                        Render();
                        var manifest = await Updates.Check();
                        if (new Version(manifest.version) <= Updates.Current)
                        {
                            notice = "Установлена актуальная версия.";
                            Render();
                            return;
                        }

                        if (Flag("running") || busy)
                        {
                            notice = "Завершите игру перед обновлением.";
                            Render();
                            return;
                        }

                        if (MessageBox.Show(this, "Установить подписанное обновление " + manifest.version + "?", "Showbase", MessageBoxButtons.YesNo) != DialogResult.Yes)
                            return;
                        updateStatus = "Загружаем подписанный выпуск…";
                        Render();
                        var setup = await Updates.Download(manifest);
                        if (Flag("running") || busy || closing)
                            return;
                        Updates.LaunchVerified(setup, manifest);
                        Close();
                    }
                    catch
                    {
                        notice = "Не удалось проверить подписанный выпуск. Текущая установка сохранена.";
                    }
                    finally
                    {
                        updating = false;
                        Render();
                    }
                });
                updateButton.Enabled = !Flag("running") && !busy && !updating;
                Row(updateButton);
                if (Flag("running"))
                    Line("Завершите лобби для установки обновлений.", 11, 38, Muted);
            }
            else if (tab == "participants")
                Participants();
            else if (tab == "events")
            {
                Head("События Host", "Текущий запуск");
                if (events.Count == 0)
                    Line("Событий пока нет", 14, 50, Muted);
                foreach (var entry in events)
                    Line(entry, 11, 30, Ink);
            }
            else if (tab == "streams")
                Streams();
            else if (tab == "account")
            {
                Account();
            }

            if ((tab == "library" || tab == "store") && acknowledged)
            {
                var id = tab == "store" && storeSelection.Length > 0 ? storeSelection : Value("gameId");
                if (CatalogItem(id) != null)
                    Row(Button("Страница игры", 155, delegate { GameInfo(id); }));
            }
            if (busy && tab != "account" && tab != "streams")
                Line("Выполняется…", 10, 28, Muted);
            if (notice != "")
                Line(notice, 10, 48, Accent);
            body.ResumeLayout(true);
            ResizeContent();
            body.AutoScrollPosition = new Point(0, oldScroll);
            if (!String.IsNullOrEmpty(focused))
                foreach (Control row in body.Controls)
                    foreach (Control child in row.Controls)
                        if (child.AccessibleName == focused && child.CanFocus)
                        {
                            child.Focus();
                            break;
                        }
        }

        void Participants()
        {
            Head("Участники", "Игроки и зрители текущей комнаты");
            if (Flag("running") && !Flag("guestOpen") && !Flag("publicPilot") && Value("gameId") == "lotomal")
            {
                Line(Flag("hasRoomPassword") ? "Общий пароль включён" : "Вход по персональным приглашениям", 11, 32, Muted);
                Row(Button("Изменить общий пароль", 215, delegate {
                    using (var dialog = new Form {Text="Пароль для новых игроков", ClientSize=new Size(D(404),D(138)), Font=Font, BackColor=Side, ForeColor=Ink, Padding=new Padding(D(14)), StartPosition=FormStartPosition.CenterParent})
                    using (var input = new TextBox {Dock=DockStyle.Top, UseSystemPasswordChar=true, MaxLength=60, AccessibleName="Пароль для новых игроков", BackColor=Card, ForeColor=Ink, BorderStyle=BorderStyle.FixedSingle})
                    using (var apply = new System.Windows.Forms.Button {Text="Сохранить (пустой — отключить)", Dock=DockStyle.Bottom, DialogResult=DialogResult.OK}) {
                        var label = new Label {Text="Пароль для новых игроков", Dock=DockStyle.Top, Height=D(26)};
                        apply.BackColor=Card; apply.ForeColor=Ink; apply.FlatStyle=FlatStyle.Flat; apply.Height=D(32);
                        dialog.Controls.Add(input); dialog.Controls.Add(label); dialog.Controls.Add(apply); dialog.AcceptButton=apply;
                        if (dialog.ShowDialog(this)==DialogResult.OK) Send(new {cmd="room-password", value=input.Text});
                    }
                }));
            }
            object value;
            var choices = new List<KeyValuePair<string, string>>();
            if (Flag("running") && state.TryGetValue("participants", out value))
                foreach (var raw in (System.Collections.IEnumerable)value)
                {
                    var p = raw as Dictionary<string, object>;
                    var role = FieldValue(p, "role");
                    if (role == "player" || role == "spectator")
                        choices.Add(new KeyValuePair<string, string>(FieldValue(p, "id"), FieldValue(p, "name") + "   /   " + (role == "player" ? "Игрок" : "Зритель")));
                }

            if (choices.Count == 0)
                Line("Подключённых участников нет", 15, 50, Muted);
            else
            {
                var roster = new DarkComboBox(Font)
                {
                    AccessibleName = "Участник",
                    Width = Math.Min(Span, D(420)),
                    DisplayMember = "Value",
                    ValueMember = "Key",
                    DataSource = choices
                };
                if (choices.Exists(x => x.Key == selectedParticipant))
                    roster.SelectedValue = selectedParticipant;
                selectedParticipant = Convert.ToString(roster.SelectedValue);
                roster.SelectionChangeCommitted += delegate
                {
                    selectedParticipant = Convert.ToString(roster.SelectedValue);
                };
                body.Controls.Add(roster);
                var kick = Button("Отключить участника", 204, delegate
                {
                    var selected = (KeyValuePair<string, string>)roster.SelectedItem;
                    if (MessageBox.Show(this, "Отключить от комнаты: " + selected.Value + "?", "Участники", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes)
                        Send(new { cmd = "kick", value = selected.Key });
                });
                kick.Enabled = !busy;
                Row(kick);
            }

            Row(Button("Вернуться в лобби", 180, delegate
            {
                Jump("lobby");
            }));
        }

        void Event(string message)
        {
            if (events.Count == 8)
                events.Dequeue();
            events.Enqueue(DateTime.Now.ToString("HH:mm:ss") + "    " + message);
        }

        const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        void DesktopOptions()
        {
            Line("Запуск и диагностика", 15, 40, Ink, true);
            string launch = "\"" + Application.ExecutablePath + "\"";
            var auto = new DarkCheckBox
            {
                Text = "Открывать Host при входе в Windows",
                Width = Span,
                Height = D(36),
                Enabled = ReleaseInfo.Scope.Length == 0 && String.IsNullOrEmpty(Environment.GetEnvironmentVariable("SHOWBASE_PROFILE"))
            };
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunKey))
                    auto.Checked = key != null && (string)key.GetValue("ShowbaseHost", "") == launch;
            }
            catch
            {
                auto.Enabled = false;
            }

            auto.CheckedChanged += delegate
            {
                try
                {
                    using (var key = Registry.CurrentUser.CreateSubKey(RunKey))
                    {
                        if (auto.Checked)
                            key.SetValue("ShowbaseHost", launch, RegistryValueKind.String);
                        else if ((string)key.GetValue("ShowbaseHost", "") == launch)
                            key.DeleteValue("ShowbaseHost", false);
                    }
                }
                catch
                {
                    notice = "Не удалось изменить автозапуск Windows.";
                    Render();
                }
            };
            body.Controls.Add(auto);
            Line("При сворачивании Host остаётся в системном трее.", 10, 34, Muted);
            Row(Button("События Host", 150, delegate
            {
                Jump("events");
            }));
        }

        void Storage()
        {
            Line("Локальное хранилище", 15, 45, Ink, true);
            Line("Комнаты и игровые пакеты хранятся на этом компьютере.", 10, 32, Muted);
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

        void RequirePlatform(Uri target)
        {
            if ((LotomalLab || target != new Uri(PublicSite)) && (target != PlatformOrigin() || !Flag("platformReady")))
                throw new InvalidOperationException("Платформа недоступна.");
        }

        string SessionFile
        {
            get
            {
                return Path.Combine(Profile.Root, "session-https-" + Profile.Hash(PublicSite).Substring(0, 12) + ".bin");
            }
        }

        static readonly byte[] sessionEntropy = Encoding.UTF8.GetBytes("Showbase Host — " + PublicSite);
        void ResetClient(Uri origin)
        {
            CancelAttempt();
            if (http != null)
                http.Dispose();
            originGeneration++;
            accountId = displayName = avatar = twitchPicture = "";
            profileStyle = new Dictionary<string, object>();
            entitlements.Clear();
            discovery = twitchLinked = restoreStarted = presenceLive = discoveryAsked = false;
            streamStatus = "";
            streamLoading = false;
            restoreAfter = DateTime.MinValue;
            streams = new Dictionary<string, object>[0];
            sessionOrigin = origin;
            cookies = new CookieContainer();
            http = NewClient(cookies);
        }

        static HttpClient NewClient(CookieContainer jar)
        {
            return new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false, CookieContainer = jar })
            {
                Timeout = TimeSpan.FromSeconds(8),
                MaxResponseContentBufferSize = 256 * 1024
            };
        }

        async void RefreshPresence()
        {
            if (accountId.Length == 0 || !Flag("publicPilot") || DateTime.UtcNow < lastPresenceRefresh.AddSeconds(25))
                return;
            lastPresenceRefresh = DateTime.UtcNow;
            var epoch = originGeneration;
            try
            {
                using (var response = await http.GetAsync(new Uri(web, "/api/session")))
                {
                    response.EnsureSuccessStatusCode();
                    if (epoch != originGeneration || closing)
                        return;
                    await ReadSession(response);
                }

                Presence(true);
                Render();
            }
            catch
            {
                if (epoch == originGeneration)
                    Event("Сессию эфира пока не удалось подтвердить");
            }
        }

        async void RestoreOnce()
        {
            if (restoreStarted || DateTime.UtcNow < restoreAfter || accountId.Length != 0 || attempt != null || sessionOrigin.Scheme != Uri.UriSchemeHttps)
                return;
            restoreStarted = true;
            int epoch = originGeneration;
            try
            {
                if (!File.Exists(SessionFile))
                    return;
                var stored = new FileInfo(SessionFile);
                if (stored.Length > 48 * 1024)
                    throw new InvalidDataException();
                var data = ProtectedData.Unprotect(File.ReadAllBytes(SessionFile), sessionEntropy, DataProtectionScope.CurrentUser);
                var pairs = json.Deserialize<Dictionary<string, SavedCookie>>(Encoding.UTF8.GetString(data));
                foreach (var item in pairs)
                    if (SessionCookie(item.Key) && item.Value.ExpiresUtc > DateTime.UtcNow.Ticks)
                        cookies.Add(sessionOrigin, new Cookie(item.Key, item.Value.Value, "/") { Secure = true, HttpOnly = true, Expires = new DateTime(item.Value.ExpiresUtc, DateTimeKind.Utc) });
                using (var response = await http.GetAsync(new Uri(sessionOrigin, "/api/session")))
                {
                    response.EnsureSuccessStatusCode();
                    if (epoch == originGeneration)
                        await ReadSession(response);
                }

                if (epoch == originGeneration)
                {
                    Presence(true);
                    Render();
                }
            }
            catch (Exception error)
            {
                if (epoch == originGeneration && !closing)
                {
                    // The network was not there yet, as right after Windows starts: the saved sign-in is tried again.
                    if (error is HttpRequestException || error is TaskCanceledException)
                    {
                        if (restoreAfter == DateTime.MinValue)
                            notice = "Сайт пока не отвечает. Вход восстановится сам, локальные комнаты доступны.";
                        restoreAfter = DateTime.UtcNow.AddSeconds(25);
                        restoreStarted = false;
                    }
                    else
                        notice = "Сессию пока не удалось подтвердить. Локальные комнаты доступны.";
                    Render();
                }
            }
        }

        sealed class SavedCookie
        {
            public string Value { get; set; }
            public long ExpiresUtc { get; set; }
        }

        bool SessionCookie(string key)
        {
            var prefix = "__Host-showbase_" + Profile.Hash(PublicSite).Substring(0, 12);
            return key == prefix || key == prefix + "_r";
        }

        void PersistSession()
        {
            if (sessionOrigin.Scheme != Uri.UriSchemeHttps)
                return;
            if (accountId.Length == 0)
            {
                if (File.Exists(SessionFile))
                    File.Delete(SessionFile);
                return;
            }

            var pairs = new Dictionary<string, SavedCookie>();
            foreach (Cookie cookie in cookies.GetCookies(new Uri(sessionOrigin, "/api/session")))
                if (cookie.HttpOnly && cookie.Secure && SessionCookie(cookie.Name) && !cookie.Expired)
                {
                    var expires = cookie.Expires == DateTime.MinValue ? DateTime.UtcNow.AddDays(7) : cookie.Expires.ToUniversalTime();
                    pairs[cookie.Name] = new SavedCookie
                    {
                        Value = cookie.Value,
                        ExpiresUtc = expires.Ticks
                    };
                }

            if (pairs.Count == 0)
                return;
            var data = ProtectedData.Protect(Encoding.UTF8.GetBytes(json.Serialize(pairs)), sessionEntropy, DataProtectionScope.CurrentUser);
            Directory.CreateDirectory(Profile.Root);
            var temp = SessionFile + "." + Guid.NewGuid().ToString("N");
            try
            {
                File.WriteAllBytes(temp, data);
                if (File.Exists(SessionFile))
                    File.Replace(temp, SessionFile, null);
                else
                    File.Move(temp, SessionFile);
            }
            finally
            {
                if (File.Exists(temp))
                    File.Delete(temp);
            }
        }

        // The channel shows in Showbase streams only while this computer runs a lobby for the internet:
        // Showbase may stay open while the streamer chats or plays something else.
        bool Presence(bool active)
        {
            if (active && !(Flag("running") && Flag("publicPilot")))
            {
                if (!presenceLive)
                    return false;
                active = false;
            }
            // Listing is always on for a Twitch account; older accounts that turned it off are switched on once.
            if (active && twitchLinked && !discovery && !discoveryAsked && accountId.Length != 0)
            {
                discoveryAsked = true;
                EnableDiscovery();
                return false;
            }
            if ((active && loggingOut) || !Flag("publicPilot") || !twitchLinked || !discovery || accountId.Length == 0 || Value("presenceDevice").Length != 64 || broker == null)
                return false;
            try
            {
                var cookie = cookies.GetCookieHeader(new Uri(web, "/api/host-presence"));
                if (cookie.Length == 0 || broker.HasExited)
                    return false;
                brokerInput.WriteLine(json.Serialize(new { cmd = "presence", value = new { active = active, cookie = cookie } }));
                presenceIssued++;
                presenceLive = active;
                return true;
            }
            catch (InvalidOperationException)
            {
            }
            catch (IOException)
            {
            }

            return false;
        }

        async Task EndPresenceBeforeLogout()
        {
            if (!Presence(false))
                return;
            int expected = presenceIssued;
            DateTime until = DateTime.UtcNow.AddSeconds(4);
            while (presenceHandled < expected && !closing && DateTime.UtcNow < until)
                await Task.Delay(80);
        }

        static string Base64Url(byte[] bytes)
        {
            return Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }

        static string Nonce()
        {
            var bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create())
                rng.GetBytes(bytes);
            return Base64Url(bytes);
        }

        void CancelAttempt()
        {
            if (attempt != null)
            {
                var pending = attempt;
                attempt = null;
                pending.Stop();
            }
        }

        // Only a bounded GET to our exact loopback callback carries a handoff ticket.
        internal static string Callback(string head, int port, string state)
        {
            string[] lines = head.Split(new[] { "\r\n" }, StringSplitOptions.None);
            string[] parts = lines[0].Split(' ');
            if (parts.Length != 3 || parts[0] != "GET" || parts[2] != "HTTP/1.1" || !parts[1].StartsWith("/callback?", StringComparison.Ordinal))
                return null;
            int hosts = 0;
            foreach (var line in lines)
                if (line.StartsWith("Host:", StringComparison.OrdinalIgnoreCase))
                {
                    if (line.Substring(5).Trim() != "127.0.0.1:" + port)
                        return null;
                    hosts++;
                }

            if (hosts != 1)
                return null;
            string result = null;
            bool matched = false;
            foreach (string pair in parts[1].Substring(10).Split('&'))
            {
                string[] kv = pair.Split(new[] { '=' }, 2);
                if (kv.Length != 2)
                    return null;
                if (kv[0] == "state" && !matched && kv[1] == state)
                    matched = true;
                else if (kv[0] == "code" && result == null && Regex.IsMatch(kv[1], @"\A[A-Za-z0-9_.~-]{60,2048}\z"))
                    result = kv[1];
                else
                    return null;
            }

            return matched ? result : null;
        }

        // The browser tab that Twitch returns to. Static text only: no scripts, nothing from the request.
        static string CallbackPage(bool ok)
        {
            string title = ok ? "Вы вошли через Twitch" : "Ссылка входа устарела";
            string text = ok
                ? "Возвращайтесь в Showbase — он закончит вход сам. Эту вкладку можно закрыть, бочонки уже ждут."
                : "Вернитесь в Showbase и нажмите «Войти через Twitch» ещё раз.";
            string mark = ok
                ? "<path d=\"M20 34l9 9 19-21\" fill=\"none\" stroke=\"#141414\" stroke-width=\"7\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>"
                : "<path d=\"M34 18v20M34 48v1\" fill=\"none\" stroke=\"#141414\" stroke-width=\"7\" stroke-linecap=\"round\"/>";
            return "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>" + title + " · Showbase</title><style>" +
                "*{box-sizing:border-box}html,body{height:100%;margin:0}body{display:grid;place-items:center;padding:24px;background:#141318;color:#fff;font:16px/1.5 \"Segoe UI\",system-ui,sans-serif;" +
                "background-image:radial-gradient(rgba(255,255,255,.06) 1.4px,transparent 1.6px);background-size:16px 16px}" +
                ".card{max-width:440px;padding:36px 34px 32px;border-radius:30px;background:#7a63ff;text-align:center;box-shadow:0 0 0 6px #141318,0 0 0 9px #fff3d1,0 30px 60px rgba(0,0,0,.45)}" +
                ".mark{width:84px;height:84px;margin:0 auto 18px;display:grid;place-items:center;border-radius:50%;background:" + (ok ? "#b8ec2f" : "#ffd52e") + ";border:5px solid #141414}" +
                "h1{margin:0 0 10px;font:900 26px/1.15 \"Segoe UI Black\",\"Segoe UI\",system-ui,sans-serif}p{margin:0;color:#f3efff}.brand{margin-top:22px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;font-size:12px;color:#fff3d1}" +
                "</style></head><body><main class=\"card\"><div class=\"mark\"><svg width=\"68\" height=\"68\" viewBox=\"0 0 68 68\" aria-hidden=\"true\">" + mark + "</svg></div><h1>" + title + "</h1><p>" + text + "</p><div class=\"brand\">Showbase</div></main></body></html>";
        }

        async Task<string> ReadCallback(TcpListener listener, int port, string state)
        {
            var deadline = Task.Delay(TimeSpan.FromMinutes(4));
            while (listener == attempt)
            {
                var pending = listener.AcceptTcpClientAsync();
                if (await Task.WhenAny(pending, deadline) != pending)
                    throw new TimeoutException();
                using (var client = await pending)
                using (var stream = client.GetStream())
                {
                    var data = new byte[16384];
                    int count = 0;
                    string request = "";
                    var requestLimit = Task.Delay(2500);
                    while (count < data.Length && request.IndexOf("\r\n\r\n", StringComparison.Ordinal) < 0)
                    {
                        var read = stream.ReadAsync(data, count, data.Length - count);
                        if (await Task.WhenAny(read, requestLimit, deadline) != read)
                            break;
                        int received = await read;
                        if (received == 0)
                            break;
                        count += received;
                        request = Encoding.ASCII.GetString(data, 0, count);
                    }

                    string code = request.EndsWith("\r\n\r\n", StringComparison.Ordinal) ? Callback(request, port, state) : null;
                    byte[] page = Encoding.UTF8.GetBytes(CallbackPage(code != null));
                    byte[] head = Encoding.ASCII.GetBytes("HTTP/1.1 " + (code == null ? "400 Bad Request" : "200 OK") + "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\nX-Content-Type-Options: nosniff\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\nContent-Length: " + page.Length + "\r\n\r\n");
                    byte[] response = new byte[head.Length + page.Length];
                    Buffer.BlockCopy(head, 0, response, 0, head.Length);
                    Buffer.BlockCopy(page, 0, response, head.Length, page.Length);
                    try
                    {
                        await stream.WriteAsync(response, 0, response.Length);
                    }
                    catch (IOException)
                    {
                    }

                    if (code != null)
                        return code;
                }

                if (deadline.IsCompleted)
                    throw new TimeoutException();
            }

            throw new OperationCanceledException();
        }

        async Task TwitchLogin()
        {
            if (attempt != null)
                return;
            if (!LocalAuthFixture && !cloudAccount && !Flag("publicPilot"))
            {
                cloudAccount = true;
                ResetClient(web);
                restoreStarted = true;
            }

            var origin = web;
            var listener = new TcpListener(IPAddress.Loopback, 0);
            HttpClient exchangeClient = null;
            try
            {
                RequirePlatform(origin);
                attempt = listener;
                notice = "Проверяем доступность Twitch…";
                Render();
                var config = json.Deserialize<Dictionary<string, object>>(await http.GetStringAsync(new Uri(origin, "/api/twitch/config")));
                if (listener != attempt)
                    return;
                if (FieldValue(config, "enabled") != "True")
                    throw new InvalidOperationException();
                listener.ExclusiveAddressUse = true;
                listener.Start(4);
                int port = ((IPEndPoint)listener.LocalEndpoint).Port;
                string state = Nonce(), verifier = Nonce(), challenge;
                using (var sha = SHA256.Create())
                    challenge = Base64Url(sha.ComputeHash(Encoding.ASCII.GetBytes(verifier)));
                Open(new Uri(origin, "/api/twitch/start?port=" + port + "&challenge=" + challenge + "&state=" + state).AbsoluteUri);
                notice = "Подтвердите вход в системном браузере.";
                Render();
                string code = await ReadCallback(listener, port, state);
                if (attempt != listener || origin != web)
                    return;
                var exchangeCookies = new CookieContainer();
                exchangeClient = NewClient(exchangeCookies);
                using (var response = await PostTo(exchangeClient, origin, "/api/twitch/exchange", new { code = code, verifier = verifier, state = state }))
                {
                    response.EnsureSuccessStatusCode();
                    if (attempt != listener || origin != web)
                        return;
                    http.Dispose();
                    http = exchangeClient;
                    exchangeClient = null;
                    cookies = exchangeCookies;
                    originGeneration++;
                    await ReadSession(response);
                }

                if (accountId.Length == 0)
                    throw new InvalidDataException();
                notice = "Вход через Twitch выполнен.";
                Presence(true);
            }
            catch (TimeoutException)
            {
                if (listener == attempt)
                    notice = "Время входа истекло. Попробуйте снова.";
            }
            catch
            {
                if (listener == attempt || attempt == null && origin == web && !Flag("platformReady") && !Flag("publicPilot"))
                    notice = "Вход через Twitch недоступен. Проверьте подключение и настройку платформы.";
            }
            finally
            {
                if (exchangeClient != null)
                    exchangeClient.Dispose();
                if (listener == attempt)
                    CancelAttempt();
                Render();
            }
        }

        async void LoadStreams()
        {
            if (streamLoading)
                return;
            int generation = originGeneration;
            streamLoading = true;
            lastStreamsCheck = DateTime.UtcNow;
            Render();
            try
            {
                var origin = discoveryOrigin;
                RequirePlatform(origin);
                var result = json.Deserialize<Dictionary<string, object>>(await images.GetStringAsync(new Uri(origin, "/api/streams")));
                if (generation != originGeneration)
                    return;
                var rows = new List<Dictionary<string, object>>();
                foreach (var entry in (System.Collections.IEnumerable)result["streams"])
                {
                    var row = entry as Dictionary<string, object>;
                    if (rows.Count == 100)
                        break;
                    if (Regex.IsMatch(FieldValue(row, "login"), @"\A[a-z0-9_]{1,25}\z"))
                        rows.Add(row);
                }

                streams = rows.ToArray();
                streamStatus = FieldValue(result, "status");
            }
            catch
            {
                if (generation == originGeneration)
                {
                    streams = new Dictionary<string, object>[0];
                    streamStatus = "unavailable";
                }
            }
            finally
            {
                if (generation == originGeneration)
                {
                    streamLoading = false;
                    if (tab == "streams")
                        Render();
                }
            }
        }

        void Streams()
        {
            Head("Сейчас в эфире", "Twitch-каналы организаторов Showbase");
            if (streamLoading)
            {
                Line("Проверяем эфиры…", 15, 50, Muted);
                return;
            }

            if (streamStatus != "ok")
                Line("Не удалось проверить эфиры", 17, 65, DetailText, true);
            else if (streams.Length == 0)
                Line("Сейчас никто не в эфире", 17, 65, DetailText, true);
            else
            {
                StreamGroup(true, "Ведут открытую игру");
                StreamGroup(false, "Другие эфиры");
            }
            Row(Button("Обновить эфиры", 165, LoadStreams));
        }

        void StreamGroup(bool withLobby, string title)
        {
            bool first = true;
            foreach (var row in streams)
            {
                bool open = FieldValue(row, "gameId").Length > 0 && Regex.IsMatch(FieldValue(row, "roomCode"), @"\A[0-9A-Fa-f]{8}\z");
                if (withLobby != open) continue;
                if (first) Line(title, 20, 46, Ink, true);
                first = false;
                var media = new FlowLayoutPanel
                {
                    Width = Span,
                    Height = D(132),
                    WrapContents = false
                };
                body.Controls.Add(media);
                StreamImage(media, FieldValue(row, "thumbnail"), 212, 124);
                StreamImage(media, FieldValue(row, "avatar"), 64, 64);
                if (media.Controls.Count == 0)
                    media.Dispose();
                Line(FieldValue(row, "name"), 14, 32, DetailText, true);
                Line(FieldValue(row, "title"), 17, 46, Ink, true);
                string game = FieldValue(row, "gameId");
                Line(FieldValue(row, "viewers") + " зрителей   /   " + FieldValue(row, "language").ToUpperInvariant() + "   /   " + (game.Length == 0 ? "Showbase открыт" : game == Value("gameId") ? Value("gameTitle") : game), 11, 32, Muted);
                string login = FieldValue(row, "login"), code = FieldValue(row, "roomCode");
                var watch = Button("Смотреть на Twitch", 195, delegate
                {
                    Open("https://www.twitch.tv/" + login);
                }, true);
                if (Regex.IsMatch(code, @"\A[0-9A-Fa-f]{8}\z"))
                    Row(watch, Button("Войти в лобби", 154, delegate
                    {
                        string page = game == "lotomal" ? "/lotomal/" : game == "quiz-board" ? "/quiz/" : game == "wheel-show" ? "/wheel/" : game == "poker-table" ? "/poker/" : "/play.html";
                        Open(new Uri(discoveryOrigin, page + "?room=" + code).AbsoluteUri);
                    }));
                else
                    Row(watch);
            }
        }

        async void StreamImage(Control parent, string url, int width, int height)
        {
            Uri uri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || uri.Scheme != "https" || !uri.IsDefaultPort || uri.UserInfo.Length != 0 || uri.Host != "static-cdn.jtvnw.net")
                return;
            var pic = new PictureBox
            {
                Width = D(width),
                Height = D(height),
                SizeMode = PictureBoxSizeMode.Zoom,
                BackColor = Card,
                AccessibleName = "Кадр эфира"
            };
            parent.Controls.Add(pic);
            pic.Disposed += delegate
            {
                if (pic.Image != null)
                    pic.Image.Dispose();
            };
            try
            {
                var bytes = await images.GetByteArrayAsync(uri);
                if (pic.IsDisposed)
                    return;
                using (var input = new MemoryStream(bytes))
                using (var image = Image.FromStream(input, false, true))
                    if (image.Width <= 2048 && image.Height <= 2048)
                        pic.Image = new Bitmap(image);
            }
            catch
            {
                if (!pic.IsDisposed)
                    pic.Dispose();
            }
        }

        void Account()
        {
            Head("Аккаунт", "Профиль платформы Showbase. Локальные комнаты доступны без входа.");
            if (loggingOut)
            {
                Line("Завершаем сессию…", 14, 45, Muted);
                return;
            }

            if (accountId != "")
            {
                Line(displayName, 16, 42, Ink, true);
                if (web.Scheme == Uri.UriSchemeHttps)
                    Row(Button("Устройства на сайте", 190, delegate
                    {
                        Open(new Uri(web, "/#profile").AbsoluteUri);
                    }));
                Line(acquired ? "В библиотеке аккаунта: " + Value("gameTitle") : "Библиотека аккаунта пока пуста", 11, 32, Muted);
                Row(Button("Открыть магазин", 174, delegate
                {
                    Jump("store");
                }, true), Button("Выйти", 100, async delegate
                {
                    await SignOut();
                }));
                return;
            }

            if (attempt == null)
            {
                Line("Профиль Showbase", 16, 36, Ink, true);
                Line("Войдите, чтобы открыть библиотеку аккаунта и управлять видимостью своего канала.", 11, 40, Muted);
                var connect = Button("Войти через Twitch", 208, async delegate
                {
                    await TwitchLogin();
                }, true);
                connect.BackColor = HostDesign.Paper;
                connect.ForeColor = HostDesign.Dark;
                connect.FlatAppearance.MouseOverBackColor = Color.White;
                Row(connect, Button("Открыть библиотеку", 198, delegate { Jump("library"); }));
            }
            else
                Row(Button("Отменить вход", 175, delegate
                {
                    CancelAttempt();
                    notice = "Вход отменён.";
                    Render();
                }));
        }

        async Task ReadSession(HttpResponseMessage r)
        {
            var s = json.Deserialize<Dictionary<string, object>>(await r.Content.ReadAsStringAsync());
            if (closing || r.RequestMessage.RequestUri.GetLeftPart(UriPartial.Authority) != sessionOrigin.GetLeftPart(UriPartial.Authority))
                throw new OperationCanceledException();
            var user = s["user"] as Dictionary<string, object>;
            var before = accountId;
            accountId = FieldValue(user, "id");
            if (accountId != before)
                nextRounds = DateTime.MinValue;
            twitchLinked = FieldValue(user, "twitchLinked") == "True";
            discovery = FieldValue(user, "discoveryEnabled") == "True";
            displayName = user == null ? "" : Convert.ToString(user["name"]);
            var twitch = user == null || !user.ContainsKey("twitch") ? null : user["twitch"] as Dictionary<string, object>;
            avatar = FieldValue(twitch, "avatar");
            if (!Regex.IsMatch(avatar, @"\Ahttps://static-cdn\.jtvnw\.net/[\w./-]{1,400}\z"))
                avatar = "";
            twitchPicture = avatar;
            // The chosen profile picture: the Twitch one, a preset emoji or a picture uploaded to the site.
            var picture = FieldValue(user, "picture");
            if (Regex.IsMatch(picture, @"\Ahttps://static-cdn\.jtvnw\.net/[\w./-]{1,400}\z") || PresetAvatar(picture) || UploadedAvatar(picture))
                avatar = picture;
            profileStyle = new Dictionary<string, object>();
            var style = user == null || !user.ContainsKey("style") ? null : user["style"] as Dictionary<string, object>;
            foreach (var key in new[] { "background", "avatar", "accent", "frame", "title" })
            {
                var value = FieldValue(style, key);
                if (Regex.IsMatch(value, key == "title" ? @"\A[a-z-]{0,20}\z" : @"\A[a-z]{2,12}\z"))
                    profileStyle[key] = value;
            }
            int version;
            if (Int32.TryParse(FieldValue(style, "avatarVersion"), out version) && version >= 0)
                profileStyle["avatarVersion"] = version;
            var bio = FieldValue(style, "bio");
            if (bio.Length <= 140)
                profileStyle["bio"] = bio;
            entitlements.Clear();
            var titles = s["library"] as System.Collections.IEnumerable;
            if (titles != null)
                foreach (var id in titles)
                    entitlements.Add(Convert.ToString(id));
            PersistSession();
        }

        // A picture uploaded to this build's site, at its versioned address.
        static bool UploadedAvatar(string value)
        {
            return value.StartsWith(PublicSite + "/api/avatar?u=", StringComparison.Ordinal) &&
                Regex.IsMatch(value.Substring(PublicSite.Length), @"\A/api/avatar\?u=[0-9a-f-]{36}&v=[1-9][0-9]{0,8}\z");
        }

        // A preset avatar is a short emoji: no Latin letters, digits or control characters.
        static bool PresetAvatar(string value)
        {
            return value.Length > 0 && value.Length <= 8 && !Regex.IsMatch(value, @"[\x00-\x7f]");
        }

        async Task<HttpResponseMessage> Post(string path, object value)
        {
            var target = web;
            int epoch = originGeneration;
            if (target != sessionOrigin)
                throw new OperationCanceledException();
            var response = await PostTo(http, target, path, value);
            if (epoch != originGeneration || closing)
            {
                response.Dispose();
                throw new OperationCanceledException();
            }

            return response;
        }

        async Task<HttpResponseMessage> PostTo(HttpClient client, Uri target, string path, object value)
        {
            RequirePlatform(target);
            using (var req = new HttpRequestMessage(HttpMethod.Post, new Uri(target, path)))
            {
                req.Headers.Add("Origin", target.GetLeftPart(UriPartial.Authority));
                req.Content = new StringContent(json.Serialize(value), Encoding.UTF8, "application/json");
                return await client.SendAsync(req);
            }
        }

        void Open(string url)
        {
            var uri = new Uri(url);
            bool twitch = uri.Scheme == "https" && uri.IsDefaultPort && uri.Host == "www.twitch.tv" && Regex.IsMatch(uri.AbsolutePath, @"\A/[a-z0-9_]{1,25}\z") && uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0;
            if (uri.IsLoopback && uri.Port == PlatformOrigin().Port)
                RequirePlatform(PlatformOrigin());
            if (!twitch && !(uri.Scheme == "http" && uri.Host == "127.0.0.1") && uri.GetLeftPart(UriPartial.Authority) != PublicSite)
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
                                brokerStopped = true;
                                state.Clear();
                                StayAwake(false);
                                acknowledged = false;
                                ResetClient(PlatformOrigin());
                                notice = "Процесс Host остановлен. Откройте клиент заново.";
                                Render();
                            }));
                        }
                        catch (InvalidOperationException)
                        {
                        }
                };
                broker.Start();
                // Windows would write in the old DOS code page: a nickname and a folder in Russian came out as question marks.
                brokerInput = new StreamWriter(broker.StandardInput.BaseStream, new UTF8Encoding(false)) { AutoFlush = true };
                broker.BeginOutputReadLine();
                broker.BeginErrorReadLine();
            }
            catch
            {
                busy = false;
                notice = "Не удалось запустить программу целиком. Установите Showbase Host ещё раз: лобби и паки сохранятся.";
                Render();
            }
        }

        void Send(string command)
        {
            if ((command == "start" || command == "recover") && tab != "lobby")
                Jump("lobby");
            Send(new { cmd = command });
        }

        void Send(object command)
        {
            if (broker == null || !acknowledged || broker.HasExited)
            {
                notice = "Программа ещё не готова или перестала отвечать. Закройте и снова откройте Showbase Host.";
                Render();
                return;
            }

            busy = true;
            notice = "";
            try
            {
                brokerInput.WriteLine(json.Serialize(command));
                Render();
            }
            catch (IOException)
            {
                busy = false;
                notice = "Связь с Host прервана.";
                Render();
            }
        }

        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        static extern uint SetThreadExecutionState(uint flags);
        /// <summary>The game is on this computer: while a lobby runs, it does not fall asleep because nobody touches the mouse. The screen may go dark.</summary>
        static void StayAwake(bool on)
        {
            SetThreadExecutionState(on ? 0x80000001 : 0x80000000);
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
                    var wasRunning = Flag("running");
                    var wasOnline = Flag("online");
                    bool lastPlatformReady = Flag("publicPilot") || Flag("platformReady");
                    state = message;
                    if (!Flag("running")) { showRoomCode = false; moreLobbyActions = false; }
                    if (wasRunning != Flag("running"))
                    {
                        StayAwake(Flag("running"));
                        Event(Flag("running") ? "Лобби запущено" : "Лобби остановлено");
                    }
                    if (wasOnline != Flag("online"))
                        Event(Flag("online") ? "Связь с relay установлена" : "Связь с relay прервана");
                    if (lastPlatformReady && !(Flag("publicPilot") || Flag("platformReady")) && !cloudAccount)
                        ResetClient(web);
                    if (lastState == line)
                    {
                        // Nothing to draw, but a registration that failed waits for its next attempt.
                        AutoDevice();
                        return;
                    }
                    lastState = line;
                    if (!acknowledged)
                    {
                        acknowledged = true;
                        busy = false;
                    }

                    if (web != sessionOrigin)
                        ResetClient(web);
                    if (Flag("platformReady") || Flag("publicPilot") || cloudAccount)
                        RestoreOnce();
                    if (tab != "account" || accountId.Length != 0)
                        Render();
                    AutoDevice();
                }

                if (type == "round")
                    ReportRound(message);

                if (type == "presence")
                    presenceHandled++;
                if (!loggingOut && type == "presence" && FieldValue(message, "ok") == "False")
                {
                    Event("Не удалось обновить видимость эфира");
                    if (FieldValue(message, "authExpired") == "True")
                        RefreshPresence();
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
                        OpenRoomScreen(url);
                    else
                    {
                        Clipboard.SetText(url);
                        notice = "Ссылка скопирована.";
                        Render();
                    }
                }

                if (type == "report")
                {
                    Clipboard.SetText((string)message["text"]);
                    notice = "Отчёт скопирован. Вставьте его в сообщение тому, кто помогает.";
                    Render();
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
            if (Flag("running") && e.CloseReason == CloseReason.UserClosing && MessageBox.Show(this, "Остановить лобби и выйти? Игроки отключатся.", "Завершить Showbase", MessageBoxButtons.YesNo) != DialogResult.Yes)
            {
                e.Cancel = true;
                return;
            }

            Presence(false);
            closing = true;
            showWait.Unregister(null);
            showSignal.Dispose();
            CloseRoomWindows();
            CancelAttempt();
            presenceTimer.Stop();
            presenceTimer.Dispose();
            tray.Visible = false;
            tray.Dispose();
            http.Dispose();
            images.Dispose();
            foreach (var image in navImages) image.Dispose();
            foreach (var thumbnail in shelfArt.Values) if (thumbnail != null) thumbnail.Dispose();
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
