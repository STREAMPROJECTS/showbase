using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;
using Showbase;

// Two programs come out of this file (scripts/desktop-build.mjs). With the packed application inside it is the installer;
// without it, it is Uninstall.exe, which lies next to the program and which Windows starts from its list of applications.
namespace Showbase.Setup
{
    /// <summary>One window for both: the mark, a line about the version, one action.</summary>
    class SetupWindow : Form
    {
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
        static readonly Color ground = Color.FromArgb(8, 8, 8), soft = Color.FromArgb(200, 200, 204);
        readonly float scale;
        readonly Image mark;
        readonly string subtitle;
        protected readonly Label status = new Label();
        protected readonly ActionButton action = new ActionButton();
        protected bool busy;
        int percent = -1;

        internal static void Prepare()
        {
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
        }
        protected int D(int pixels) { return (int)Math.Round(pixels * scale); }

        protected SetupWindow(string title, string subtitle, string about, string button)
        {
            using (var graphics = Graphics.FromHwnd(IntPtr.Zero)) scale = graphics.DpiX / 96;
            this.subtitle = subtitle;
            Text = title + (ReleaseInfo.Scope.Length == 0 ? "" : " · Preview");
            AutoScaleMode = AutoScaleMode.None;
            ClientSize = new Size(D(560), D(312));
            MaximizeBox = false;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = ground;
            ForeColor = Color.White;
            DoubleBuffered = true;
            // Windows gives no icon for a file that is started from a network folder.
            try { Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); }
            catch (ArgumentException) { }
            Font = new Font(HostDesign.TextFace, 10.5f);
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("brand.png")) mark = new Bitmap(stream);
            status.SetBounds(D(32), D(136), D(496), D(74));
            status.ForeColor = soft;
            status.Text = about;
            Controls.Add(status);
            action.SetBounds(D(32), D(242), D(250), D(46));
            action.Text = action.AccessibleName = button;
            Controls.Add(action);
            AcceptButton = action;
            FormClosing += (s, e) => { if (busy) e.Cancel = true; };
        }
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            DarkChrome.Caption(Handle);
        }
        /// <summary>How much is done, 0–100; a negative number takes the bar away. May be called from any thread.</summary>
        protected void Progress(int done)
        {
            if (IsHandleCreated && InvokeRequired) { BeginInvoke((Action)delegate { Progress(done); }); return; }
            if (percent == done) return;
            percent = done;
            Invalidate();
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.DrawImage(mark, new Rectangle(D(28), D(28), D(80), D(80)));
            HostDesign.Title(g, "Showbase Host", new Rectangle(D(124), D(30), D(420), D(46)), D(34), Color.White);
            TextRenderer.DrawText(g, subtitle, Font, new Rectangle(D(124), D(78), D(410), D(28)), Color.FromArgb(150, 150, 156), TextFormatFlags.Left | TextFormatFlags.NoPrefix);
            if (percent < 0) return;
            var bar = new Rectangle(D(32), D(214), D(496), D(8));
            using (var path = HostDesign.Rounded(bar, D(4)))
            using (var fill = new SolidBrush(Color.FromArgb(44, 44, 48))) g.FillPath(fill, path);
            bar.Width = Math.Max(D(8), bar.Width * Math.Min(100, percent) / 100);
            using (var path = HostDesign.Rounded(bar, D(4)))
            using (var fill = new SolidBrush(ActionButton.Lime)) g.FillPath(fill, path);
        }
    }

    sealed class ActionButton : Button
    {
        internal static readonly Color Lime = Color.FromArgb(184, 236, 47);
        bool over;
        internal ActionButton()
        {
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
            Cursor = Cursors.Hand;
        }
        protected override void OnMouseEnter(EventArgs e) { over = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { over = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(Parent.BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var box = new Rectangle(2, 2, Width - 5, Height - 5);
            using (var path = HostDesign.Rounded(box, box.Height / 2 - 1))
            {
                using (var fill = new SolidBrush(!Enabled ? Color.FromArgb(58, 58, 62) : over ? Color.FromArgb(205, 247, 92) : Lime)) g.FillPath(fill, path);
                if (Focused && ShowFocusCues) using (var ring = new Pen(Color.White, 2)) g.DrawPath(ring, path);
            }
            HostDesign.Title(g, Text, new Rectangle(0, 0, Width, Height), (int)(Height * .36f), Enabled ? Color.FromArgb(11, 11, 12) : Color.FromArgb(170, 170, 176), true, true);
        }
    }

    sealed class InstallWindow : SetupWindow
    {
        string executable;
        internal InstallWindow() : base("Установка Showbase Host", "Версия " + ReleaseInfo.Version + (ReleaseInfo.Scope.Length == 0 ? "" : " · " + ReleaseInfo.Site),
            "Программа для ведущего: игры, приглашения и управление лобби. Она ставится только для вас, права администратора не нужны.", "Установить")
        {
            action.Click += async delegate
            {
                if (executable != null)
                {
                    Process.Start(executable);
                    Close();
                    return;
                }
                if (Place.Running())
                {
                    status.Text = "Завершите игру и закройте Showbase Host, потом нажмите «Установить» ещё раз.";
                    return;
                }
                busy = true;
                action.Enabled = false;
                status.Text = "Ставим программу и игры. Обычно это меньше минуты.";
                Progress(0);
                try
                {
                    executable = await Task.Run(() => Place.Install(Progress));
                    status.Text = "Готово. Выберите игру в библиотеке, создайте лобби и отправьте ссылку в чат.";
                    action.Text = action.AccessibleName = "Открыть Showbase Host";
                }
                catch (Exception e)
                {
                    status.Text = "Не удалось установить. " + e.Message;
                }
                finally
                {
                    Progress(-1);
                    action.Enabled = true;
                    busy = false;
                    action.Focus();
                }
            };
        }
    }

    sealed class RemoveWindow : SetupWindow
    {
        readonly CheckBox data = new CheckBox();
        bool done;
        internal RemoveWindow() : base("Удаление Showbase Host", "Версия " + ReleaseInfo.Version,
            "Программа и игры будут удалены с этого компьютера. Аккаунт Showbase останется: его можно удалить на сайте, в профиле.", "Удалить")
        {
            data.SetBounds(D(34), D(204), D(494), D(28));
            data.Text = "Удалить и мои лобби, паки и настройки";
            data.AccessibleName = data.Text;
            data.ForeColor = Color.White;
            Controls.Add(data);
            action.Click += async delegate
            {
                if (done) { Close(); return; }
                if (Place.Running())
                {
                    status.Text = "Завершите игру и закройте Showbase Host, потом нажмите «Удалить» ещё раз.";
                    return;
                }
                busy = true;
                action.Enabled = data.Enabled = false;
                status.Text = "Удаляем файлы…";
                var all = data.Checked;
                try
                {
                    var rooms = await Task.Run(() => Place.Remove(all));
                    done = true;
                    data.Visible = false;
                    status.Text = "Showbase Host удалён." + (!all ? " Лобби, паки и настройки остались на случай, если вы установите программу снова."
                        : rooms != null ? " Папка с лобби, которую вы выбрали сами, осталась: " + rooms : "");
                    action.Text = action.AccessibleName = "Закрыть";
                }
                catch (Exception e)
                {
                    status.Text = "Не удалось удалить. " + e.Message;
                }
                finally
                {
                    action.Enabled = data.Enabled = true;
                    busy = false;
                    action.Focus();
                }
            };
        }
    }

    /// <summary>What is put on the computer, and how it is taken away.</summary>
    static class Place
    {
        const string AppName = "Showbase Host";
        static readonly string test = Environment.GetEnvironmentVariable("SHOWBASE_INSTALL_TEST_ROOT");
        static readonly string suffix = ReleaseInfo.Scope.Length == 0 ? "" : " " + ReleaseInfo.Scope;
        static readonly Regex versionFolder = new Regex(@"\A\d+\.\d+\.\d+-[0-9A-F]{16}\z"), unfinished = new Regex(@"\Ainstall-[0-9a-f]{32}\z");
        static readonly string root = Path.GetFullPath(Path.Combine(
            test ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Showbase Alpha"), ReleaseInfo.Scope));
        internal static bool Testing { get { return !String.IsNullOrWhiteSpace(test); } }

        internal static bool Running()
        {
            System.Threading.Mutex open;
            if (!System.Threading.Mutex.TryOpenExisting(@"Local\Showbase.Host.Alpha" + ReleaseInfo.Scope, out open)) return false;
            open.Dispose();
            return true;
        }

        // The entry in «Приложения» of the Windows settings, for this user only. A test names a key of its own or gets none.
        static string ListKey
        {
            get
            {
                if (!Testing) return @"Software\Microsoft\Windows\CurrentVersion\Uninstall\" + AppName + suffix;
                var key = Environment.GetEnvironmentVariable("SHOWBASE_INSTALL_TEST_KEY");
                return key != null && Regex.IsMatch(key, @"\ASoftware\\Showbase Test\\[\w-]+\z") ? key : null;
            }
        }
        static void Enlist(string version, string executable, long bytes)
        {
            if (ListKey == null) return;
            var remove = "\"" + Path.Combine(version, "Uninstall.exe") + "\"";
            using (var key = Registry.CurrentUser.CreateSubKey(ListKey))
            {
                key.SetValue("DisplayName", AppName + suffix);
                key.SetValue("DisplayVersion", ReleaseInfo.Version);
                key.SetValue("DisplayIcon", executable);
                key.SetValue("Publisher", "Showbase");
                key.SetValue("URLInfoAbout", ReleaseInfo.Site);
                key.SetValue("InstallLocation", root);
                key.SetValue("UninstallString", remove);
                key.SetValue("QuietUninstallString", remove + " --quiet");
                key.SetValue("EstimatedSize", (int)(bytes / 1024), RegistryValueKind.DWord);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }

        static string Link(Environment.SpecialFolder folder)
        {
            return Path.Combine(Environment.GetFolderPath(folder), AppName + suffix + ".lnk");
        }
        static void Links(string version, string executable)
        {
            if (Testing) return;
            // The desktop gets its icon once. Whoever deleted it does not find it again after an update.
            var first = !File.Exists(Link(Environment.SpecialFolder.Programs));
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            foreach (var path in first ? new[] { Link(Environment.SpecialFolder.Programs), Link(Environment.SpecialFolder.DesktopDirectory) } : new[] { Link(Environment.SpecialFolder.Programs), (string)Ours(shell, Link(Environment.SpecialFolder.DesktopDirectory)) })
            {
                if (path == null) continue;
                dynamic link = shell.CreateShortcut(path);
                link.TargetPath = executable;
                link.WorkingDirectory = version;
                link.Description = AppName;
                link.Save();
            }
        }
        /// <summary>The shortcut, if it is there and leads into the folder of the program.</summary>
        static string Ours(dynamic shell, string path)
        {
            if (!File.Exists(path)) return null;
            string target = shell.CreateShortcut(path).TargetPath;
            return target.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) ? path : null;
        }

        // «Запускать вместе с Windows» from the settings of the program (ClientShell.cs).
        static void ForgetAutostart()
        {
            var name = Testing ? (ListKey == null ? null : ListKey + "-run") : @"Software\Microsoft\Windows\CurrentVersion\Run";
            if (name == null || ReleaseInfo.Scope.Length != 0) return;
            using (var key = Registry.CurrentUser.OpenSubKey(name, true))
            {
                var launch = key == null ? null : key.GetValue("ShowbaseHost") as string;
                if (launch != null && launch.Trim().Trim('"').StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) key.DeleteValue("ShowbaseHost", false);
            }
        }

        /// <summary>Takes the program away, with the data when asked. Returns the folder of rooms that the person has chosen in the
        /// settings, if it is outside the profile: it is theirs, so it is only named.</summary>
        internal static string Remove(bool data)
        {
            if (Running()) throw new IOException("Программа ещё открыта.");
            if (Directory.Exists(root))
            {
                var guard = Path.Combine(root, ".install.lock");
                using (new FileStream(guard, FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
                    foreach (var folder in new DirectoryInfo(root).GetDirectories().Where(d => versionFolder.IsMatch(d.Name) || unfinished.IsMatch(d.Name)))
                        Discard(folder);
                File.Delete(guard);
                // Anything else in the folder is not ours.
                if (!Directory.EnumerateFileSystemEntries(root).Any()) Directory.Delete(root);
            }
            if (!Testing)
            {
                dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                foreach (var folder in new[] { Environment.SpecialFolder.Programs, Environment.SpecialFolder.DesktopDirectory })
                {
                    var link = (string)Ours(shell, Link(folder));
                    if (link != null) File.Delete(link);
                }
            }
            ForgetAutostart();
            if (ListKey != null) Registry.CurrentUser.DeleteSubKeyTree(ListKey, false);
            if (!data) return null;
            var profile = Testing ? Environment.GetEnvironmentVariable("SHOWBASE_PROFILE")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Showbase", "Alpha", ReleaseInfo.Scope);
            if (String.IsNullOrWhiteSpace(profile) || !Directory.Exists(profile)) return null;
            var settings = Path.Combine(profile, "host.json");
            var chosen = File.Exists(settings) ? Regex.Match(File.ReadAllText(settings), "\"data\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"") : Match.Empty;
            var rooms = chosen.Success ? Regex.Unescape(chosen.Groups[1].Value) : "";
            // The builds for tests keep their own profiles in folders of this one.
            var others = new DirectoryInfo(profile).GetDirectories().Where(d => File.Exists(Path.Combine(d.FullName, "host.json")) || Directory.Exists(Path.Combine(d.FullName, "client-webview"))).Select(d => d.FullName).ToArray();
            if (others.Length == 0) Again(delegate { Directory.Delete(profile, true); });
            else
            {
                foreach (var folder in Directory.GetDirectories(profile).Except(others)) { var one = folder; Again(delegate { Directory.Delete(one, true); }); }
                foreach (var file in Directory.GetFiles(profile)) { var one = file; Again(delegate { File.Delete(one); }); }
            }
            return rooms.Length != 0 && Directory.Exists(rooms) ? rooms : null;
        }
        // The program closes a moment after its window, and the first Uninstall.exe still leaves the folder.
        static void Discard(DirectoryInfo folder)
        {
            var gone = Path.Combine(root, "install-" + Guid.NewGuid().ToString("N"));
            Again(delegate { folder.MoveTo(gone); });
            Again(delegate { Directory.Delete(gone, true); });
        }
        static void Again(Action step)
        {
            for (int i = 0; ; i++)
                try { step(); return; }
                catch (DirectoryNotFoundException) { return; }
                catch (Exception e)
                {
                    if (!(e is IOException || e is UnauthorizedAccessException)) throw;
                    if (i == 40) throw new IOException("Файлы программы заняты. Закройте Showbase Host и попробуйте ещё раз.");
                    System.Threading.Thread.Sleep(250);
                }
        }

        internal static string Install(Action<int> progress)
        {
            Directory.CreateDirectory(root);
            var assembly = Assembly.GetExecutingAssembly();
            string build;
            using (var stream = assembly.GetManifestResourceStream("payload.zip"))
            using (var sha = SHA256.Create())
            {
                build = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").Substring(0, 16);
            }

            var version = Path.Combine(root, ReleaseInfo.Version + "-" + build);
            var executable = Path.Combine(version, "ShowbaseHost.exe");
            long total = 0;
            using (new FileStream(Path.Combine(root, ".install.lock"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
            {
                var stage = Path.Combine(root, "install-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(stage);
                try
                {
                    using (var resource = assembly.GetManifestResourceStream("payload.zip"))
                    using (var zip = new ZipArchive(resource, ZipArchiveMode.Read))
                    {
                        if(zip.Entries.Count > 12000) throw new InvalidDataException("Слишком много файлов в пакете.");
                        long all = Math.Max(1, zip.Entries.Sum(entry => entry.Length));
                        foreach (var entry in zip.Entries)
                        {
                            if(entry.Length > 256L * 1024 * 1024 || (total += entry.Length) > 512L * 1024 * 1024 || entry.FullName.IndexOf(':') >= 0) throw new InvalidDataException("Некорректный пакет.");
                            var file = Path.GetFullPath(Path.Combine(stage, entry.FullName));
                            if (!file.StartsWith(stage + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                                throw new InvalidDataException("Недопустимое имя файла");
                            if (String.IsNullOrEmpty(entry.Name))
                            {
                                Directory.CreateDirectory(file);
                                continue;
                            }

                            Directory.CreateDirectory(Path.GetDirectoryName(file));
                            using (var input = entry.Open())
                            using (var output = new FileStream(file, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                                input.CopyTo(output);
                            progress((int)(total * 95 / all));
                        }
                    }

                    if (!File.Exists(Path.Combine(stage, "ShowbaseHost.exe")) || !File.Exists(Path.Combine(stage, "runtime", "node.exe")))
                        throw new InvalidDataException("Отсутствует runtime");
                    // The companion download is copied from this installer, outside its ZIP.
                    File.Copy(assembly.Location, Path.Combine(stage, "Showbase-Alpha-Setup.exe"));
                    total += new FileInfo(assembly.Location).Length;
                    if (!Directory.Exists(version))
                        Directory.Move(stage, version);
                    else
                        Repair(stage, version);
                }
                finally
                {
                    if (Directory.Exists(stage))
                        Directory.Delete(stage, true);
                }
                ClearOld(version);
            }
            Enlist(version, executable, total);
            // The program is in place already: a desktop that takes no icons is no failed installation.
            try { Links(version, executable); }
            catch (Exception) { }
            return executable;
        }

        // Every version lives in a folder of its own, a quarter of a gigabyte each. The two before this one stay for
        // a way back; the rest go. Rooms, packs and settings are in the profile, not here.
        static void ClearOld(string version)
        {
            try
            {
                var old = new DirectoryInfo(root).GetDirectories()
                    .Where(d => versionFolder.IsMatch(d.Name) && !String.Equals(d.FullName, version, StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(d => d.CreationTimeUtc).Skip(2).ToArray();
                foreach (var one in old)
                    try
                    {
                        // A program that still runs from there keeps its folder: it cannot be renamed.
                        var gone = Path.Combine(root, "install-" + Guid.NewGuid().ToString("N"));
                        one.MoveTo(gone);
                        Directory.Delete(gone, true);
                    }
                    catch (IOException)
                    {
                    }
                    catch (UnauthorizedAccessException)
                    {
                    }
            }
            catch (IOException)
            {
            }
        }

        static bool SameFile(string source, string target)
        {
            if (!File.Exists(target) || new FileInfo(source).Length != new FileInfo(target).Length)
                return false;
            using (var sha = SHA256.Create())
            using (var expected = File.OpenRead(source))
            using (var installed = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                return sha.ComputeHash(expected).SequenceEqual(sha.ComputeHash(installed));
        }

        static void Repair(string stage, string version)
        {
            if ((File.GetAttributes(version) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Папка установки содержит ссылку.");
            foreach (var directory in Directory.GetDirectories(stage))
            {
                var target = Path.Combine(version, Path.GetFileName(directory));
                Directory.CreateDirectory(target);
                Repair(directory, target);
            }
            foreach (var file in Directory.GetFiles(stage))
            {
                var target = Path.Combine(version, Path.GetFileName(file));
                if (File.Exists(target) && (File.GetAttributes(target) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Файл установки содержит ссылку.");
                if (SameFile(file, target)) continue;
                if (File.Exists(target))
                    File.Replace(file, target, null);
                else
                    File.Move(file, target);
            }
        }
    }

    static class Program
    {
        // --update comes from a running Host that verified this installer and shows the update
        // in its own window: wait for it to close, install without a window and start the new Host.
        static bool UpdateQuietly()
        {
            for (int i = 0; i < 120 && Place.Running(); i++) System.Threading.Thread.Sleep(500);
            try
            {
                Process.Start(Place.Install(delegate { }));
                return true;
            }
            catch
            {
                return false;
            }
        }

        // A running program cannot delete itself: the work is done by a copy in the temporary folder.
        const string copyName = "Showbase-Uninstall-";
        static int StepAside(string[] args)
        {
            var temp = Path.GetTempPath();
            foreach (var old in Directory.GetFiles(temp, copyName + "*.exe"))
                try { File.Delete(old); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            var copy = Path.Combine(temp, copyName + Guid.NewGuid().ToString("N") + ".exe");
            File.Copy(Assembly.GetExecutingAssembly().Location, copy);
            Process.Start(new ProcessStartInfo(copy, String.Join(" ", new[] { "--remove" }.Concat(args))) { UseShellExecute = false, WorkingDirectory = temp });
            return 0;
        }
        static int Uninstall(string[] args)
        {
            var known = new[] { "--remove", "--quiet", "--data" };
            if (args.Any(a => !known.Contains(a))) return 2;
            if (!args.Contains("--remove")) return StepAside(args);
            if (args.Contains("--quiet"))
                try
                {
                    Place.Remove(args.Contains("--data"));
                    return 0;
                }
                catch
                {
                    return 1;
                }
            SetupWindow.Prepare();
            Application.Run(new RemoveWindow());
            return 0;
        }

        [STAThread]
        public static int Main(string[] args)
        {
            if (Assembly.GetExecutingAssembly().GetManifestResourceInfo("payload.zip") == null) return Uninstall(args);
            if (args.Length == 1 && args[0] == "--verify-install" && Place.Testing)
            {
                try
                {
                    Place.Install(delegate { });
                    return 0;
                }
                catch
                {
                    return 1;
                }
            }

            // A failed quiet update falls back to the installer window, where the organizer can retry.
            if (args.Length == 1 && args[0] == "--update" && UpdateQuietly())
                return 0;
            SetupWindow.Prepare();
            Application.Run(new InstallWindow());
            return 0;
        }
    }
}
