using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

public class OriginalWindowCheck : MarshalByRefObject
{
    static IEnumerable<Control> Children(Control root)
    {
        foreach (Control child in root.Controls)
        {
            yield return child;
            foreach (Control descendant in Children(child))
                yield return descendant;
        }
    }

    static Button WaitButton(Form form, string caption)
    {
        var until = DateTime.UtcNow.AddSeconds(15);
        do
        {
            Application.DoEvents();
            var match = Children(form).OfType<Button>()
                .FirstOrDefault(button => button.Text == caption && button.Visible && button.Enabled);
            if (match != null)
                return match;
            Thread.Sleep(50);
        } while (DateTime.UtcNow < until);
        throw new Exception("Missing native control: " + caption);
    }

    public void Run()
    {
        var path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "ShowbaseHost.exe");
        var type = Assembly.LoadFrom(path).GetType("Showbase.HostWindow", true);
        using (var form = (Form)Activator.CreateInstance(type))
        {
            form.ShowInTaskbar = false;
            form.Opacity = 0;
            form.Show();
            try
            {
                WaitButton(form, "Библиотека").PerformClick();
                foreach (var caption in new[] {
                    "Открыть Lotomal", "Темы игры", "Игрок 1", "Игрок 2", "Пригласить игрока",
                    "Вернуть игрока по месту", "Панель ведущего", "Ссылка OBS"
                })
                    WaitButton(form, caption);

                // This normal button reaches the installed supervisor without opening a personal browser.
                WaitButton(form, "Панель ведущего").PerformClick();
                var until = DateTime.UtcNow.AddSeconds(10);
                do
                {
                    Application.DoEvents();
                    if (Children(form).Any(control => control.Text == "Сначала создайте лобби в оригинальном Lotomal"))
                    {
                        Console.WriteLine("PASS installed WinForms library, eight enabled controls, original supervisor response");
                        return;
                    }
                    Thread.Sleep(50);
                } while (DateTime.UtcNow < until);
                var notice = Convert.ToString(type.GetField("notice", BindingFlags.NonPublic | BindingFlags.Instance).GetValue(form));
                // Only emit known diagnostic categories. Native notices may otherwise contain local paths.
                var reason = notice == "Некорректная команда" ? "invalid first command"
                    : notice == "Не удалось получить ответ Host." ? "invalid supervisor response"
                    : notice == "Повреждены файлы локального Lotomal" ? "package integrity"
                    : notice.Length == 0 ? "empty notice" : "unexpected notice";
                throw new Exception("Missing native supervisor response (" + reason + ")");
            }
            finally
            {
                form.Close();
                Application.DoEvents();
            }
        }
    }

    [STAThread]
    public static void Main(string[] args)
    {
        // Exercise the Windows console encoding that prefixes the first redirected command with a BOM.
        Console.InputEncoding = new System.Text.UTF8Encoding(true);
        var setup = new AppDomainSetup { ApplicationBase = Path.GetFullPath(args[0]) };
        var app = AppDomain.CreateDomain("installed-host-ui", null, setup);
        try
        {
            var fixture = Assembly.GetExecutingAssembly().Location;
            var probe = (OriginalWindowCheck)app.CreateInstanceFromAndUnwrap(fixture, typeof(OriginalWindowCheck).FullName);
            probe.Run();
        }
        finally
        {
            AppDomain.Unload(app);
        }
    }
}
