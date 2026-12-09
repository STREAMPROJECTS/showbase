using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace Showbase.Setup
{
    class SetupForm : Form
    {
        readonly Button install = new Button();
        readonly Label status = new Label();
        bool installing;
        string executable;
        public SetupForm() : this(false) { }
        // --update comes from a running Host that verified this installer: wait for it to close,
        // install without questions and start the new Host.
        public SetupForm(bool update)
        {
            Text = "Установка Showbase Host" + (Showbase.ReleaseInfo.Scope.Length == 0 ? "" : " · Preview");
            ClientSize = new Size(560, 278);
            MaximizeBox = false;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(16, 19, 24);
            ForeColor = Color.FromArgb(241, 241, 234);
            Font = new Font("Segoe UI", 10);
            Controls.Add(new Label { Text = "▰   SHOWBASE", Left = 28, Top = 22, Width = 500, Height = 34, ForeColor = Color.FromArgb(194, 249, 114), Font = new Font("Segoe UI", 15, FontStyle.Bold) });
            Controls.Add(new Label { Text = "Showbase Host", Left = 26, Top = 68, Width = 500, Height = 48, Font = new Font("Segoe UI", 24, FontStyle.Bold) });
            status.SetBounds(29, 129, 504, 66);
            status.Text = (Showbase.ReleaseInfo.Scope.Length == 0 ? "Alpha " : "Preview " + Showbase.ReleaseInfo.Site + " · ") + Showbase.ReleaseInfo.Version + " для Windows x64. Клиент и игровой runtime будут установлены для текущего пользователя.";
            Controls.Add(status);
            install.SetBounds(29, 209, 205, 42);
            install.Text = "Установить";
            install.AccessibleName = "Установить";
            install.FlatStyle = FlatStyle.Flat;
            install.FlatAppearance.BorderSize = 0;
            install.BackColor = Color.FromArgb(194, 249, 114);
            install.ForeColor = BackColor;
            install.Click += async delegate
            {
                if (executable != null)
                {
                    Process.Start(executable);
                    Close();
                    return;
                }

                System.Threading.Mutex openHost;
                if (System.Threading.Mutex.TryOpenExisting(@"Local\Showbase.Host.Alpha" + Showbase.ReleaseInfo.Scope, out openHost)) {
                    openHost.Dispose();
                    status.Text = "Завершите игру и закройте Showbase Host перед установкой.";
                    return;
                }
                installing = true;
                install.Enabled = false;
                status.Text = "Устанавливаем файлы приложения…";
                try
                {
                    executable = await Task.Run((Func<string>)Install);
                    status.Text = "Showbase Host установлен. Выберите игровой модуль и создайте лобби.";
                    install.Text = "Открыть Showbase Host";
                }
                catch (Exception e)
                {
                    status.Text = "Не удалось установить. " + e.Message;
                }
                finally
                {
                    install.Enabled = true;
                    installing = false;
                }
            };
            Controls.Add(install);
            FormClosing += (s, e) =>
            {
                if (installing)
                    e.Cancel = true;
            };
            if (update)
                Shown += async delegate
                {
                    install.Enabled = false;
                    status.Text = "Обновляем Showbase Host до версии " + Showbase.ReleaseInfo.Version + "…";
                    for (int i = 0; i < 120; i++)
                    {
                        System.Threading.Mutex openHost;
                        if (!System.Threading.Mutex.TryOpenExisting(@"Local\Showbase.Host.Alpha" + Showbase.ReleaseInfo.Scope, out openHost))
                            break;
                        openHost.Dispose();
                        await Task.Delay(500);
                    }
                    install.Enabled = true;
                    install.PerformClick();
                    await Task.Delay(100);
                    while (installing)
                        await Task.Delay(100);
                    if (executable != null)
                        install.PerformClick();
                };
        }

        static string Install()
        {
            var test = Environment.GetEnvironmentVariable("SHOWBASE_INSTALL_TEST_ROOT");
            var root = test ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Showbase Alpha");
            root = Path.GetFullPath(Path.Combine(root, Showbase.ReleaseInfo.Scope));
            Directory.CreateDirectory(root);
            var assembly = Assembly.GetExecutingAssembly();
            string build;
            using (var stream = assembly.GetManifestResourceStream("payload.zip"))
            using (var sha = SHA256.Create())
            {
                build = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").Substring(0, 16);
            }

            var version = Path.Combine(root, Showbase.ReleaseInfo.Version + "-" + build);
            var executable = Path.Combine(version, "ShowbaseHost.exe");
            using (new FileStream(Path.Combine(root, ".install.lock"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
            {
                var stage = Path.Combine(root, "install-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(stage);
                try
                {
                    using (var resource = assembly.GetManifestResourceStream("payload.zip"))
                    using (var zip = new ZipArchive(resource, ZipArchiveMode.Read))
                    {
                        long total = 0;
                        if(zip.Entries.Count > 12000) throw new InvalidDataException("Слишком много файлов в пакете.");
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
                        }
                    }

                    if (!File.Exists(Path.Combine(stage, "ShowbaseHost.exe")) || !File.Exists(Path.Combine(stage, "runtime", "node.exe")))
                        throw new InvalidDataException("Отсутствует runtime");
                    // The companion download is copied from this installer, outside its ZIP.
                    File.Copy(assembly.Location, Path.Combine(stage, "Showbase-Alpha-Setup.exe"));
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
            }

            if (test == null)
            {
                Type wsh = Type.GetTypeFromProgID("WScript.Shell");
                dynamic shell = Activator.CreateInstance(wsh);
                string shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Showbase Host" + (Showbase.ReleaseInfo.Scope.Length == 0 ? "" : " " + Showbase.ReleaseInfo.Scope) + ".lnk");
                dynamic link = shell.CreateShortcut(shortcut);
                link.TargetPath = executable;
                link.WorkingDirectory = version;
                link.Description = "Showbase Host Alpha";
                link.Save();
            }

            return executable;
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

        [STAThread]
        public static int Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--verify-install" && !String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("SHOWBASE_INSTALL_TEST_ROOT")))
            {
                try
                {
                    Install();
                    return 0;
                }
                catch
                {
                    return 1;
                }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm(args.Length == 1 && args[0] == "--update"));
            return 0;
        }
    }
}
