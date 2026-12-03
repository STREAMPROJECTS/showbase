// Test-only renderer for an installed WinForms assembly. Never packaged with Host.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

public class ProductUxCapture : MarshalByRefObject
{
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    readonly Timer poll = new Timer { Interval = 150 };

    static void Paint(Control control, Graphics canvas, Point at)
    {
        if (!control.Visible || control.Width <= 0 || control.Height <= 0) return;
        using (var pixels = new Bitmap(control.Width, control.Height, PixelFormat.Format24bppRgb))
        {
            control.DrawToBitmap(pixels, new Rectangle(Point.Empty, pixels.Size));
            canvas.DrawImageUnscaled(pixels, at);
        }
        var saved = canvas.Save();
        var client = control.RectangleToScreen(control.ClientRectangle);
        var offset = control.Parent.PointToClient(client.Location);
        var childOrigin = new Point(at.X + offset.X - control.Left, at.Y + offset.Y - control.Top);
        canvas.IntersectClip(new Rectangle(childOrigin, control.ClientSize));
        for (int i = control.Controls.Count - 1; i >= 0; i--)
        {
            var child = control.Controls[i];
            Paint(child, canvas, new Point(childOrigin.X + child.Left, childOrigin.Y + child.Top));
        }
        canvas.Restore(saved);
    }

    public void Listen()
    {
        string scratch = Environment.GetEnvironmentVariable("SHOWBASE_UX_SIGNALS");
        string output = Environment.GetEnvironmentVariable("SHOWBASE_UX_OUTPUT");
        string request = Path.Combine(scratch, "capture.txt");
        poll.Tick += delegate {
            var form = Application.OpenForms["ShowbaseHost"];
            if (form == null || !File.Exists(request)) return;
            var name = File.ReadAllText(request).Trim();
            File.Delete(request);
            if (!System.Text.RegularExpressions.Regex.IsMatch(name, @"\Ahost-[a-z0-9-]+\.png\z")) return;
            try {
                form.Refresh();
                bool frame = name.EndsWith("-1920.png");
                var size = frame ? form.Size : form.ClientSize;
                using (var image = new Bitmap(size.Width,size.Height,PixelFormat.Format24bppRgb))
                using (var canvas = Graphics.FromImage(image))
                {
                    if(frame) {
                        form.DrawToBitmap(image,new Rectangle(Point.Empty,image.Size));
                        var origin=form.PointToScreen(Point.Empty);
                        canvas.TranslateTransform(origin.X-form.Left,origin.Y-form.Top);
                    }
                    using(var background=new SolidBrush(form.BackColor))
                        canvas.FillRectangle(background,form.ClientRectangle);
                    for(int i=form.Controls.Count-1; i>=0; i--)
                    {
                        var child=form.Controls[i];
                        Paint(child,canvas,child.Location);
                    }
                    var colors=new HashSet<int>();
                    for(int y=22;y<image.Height;y+=17)
                        for(int x=16;x<image.Width;x+=19) colors.Add(image.GetPixel(x,y).ToArgb());
                    if(colors.Count<12) throw new InvalidDataException("Empty WinForms frame");
                    image.Save(Path.Combine(output,name),ImageFormat.Png);
                }
                File.WriteAllText(Path.Combine(scratch,"done.txt"),name);
            } catch(Exception e) {File.WriteAllText(Path.Combine(scratch,"failed.txt"),e.GetType().Name);}
        };
        EventHandler ready=null;
        ready=delegate { Application.Idle -= ready; poll.Start(); };
        Application.Idle+=ready;
    }
    [STAThread]
    public static int Main(string[] args)
    {
        SetProcessDPIAware();
        string installed=Path.GetFullPath(Environment.GetEnvironmentVariable("SHOWBASE_UX_INSTALLED_EXE"));
        var domain=AppDomain.CreateDomain("Installed Showbase",null,
            new AppDomainSetup {ApplicationBase=Path.GetDirectoryName(installed)});
        var helper=(ProductUxCapture)domain.CreateInstanceFromAndUnwrap(
            Assembly.GetExecutingAssembly().Location,typeof(ProductUxCapture).FullName);
        helper.Listen();
        return domain.ExecuteAssembly(installed);
    }
}
