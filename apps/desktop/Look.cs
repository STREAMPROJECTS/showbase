using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// The look shared by the program (Host.cs, HostDesign.cs) and its installer (Setup.cs).
namespace Showbase
{
    internal static class HostDesign
    {
        internal static readonly Color Paper = Color.FromArgb(250, 248, 243);
        internal static readonly Color Dark = Color.FromArgb(21, 21, 22);
        internal static readonly Color Peach = Color.FromArgb(255, 195, 159);
        internal static readonly Color Sky = Color.FromArgb(168, 219, 250);
        internal static readonly Color Orchid = Color.FromArgb(213, 182, 251);
        internal static readonly Color Sun = Color.FromArgb(255, 219, 130);
        internal static readonly Color Edge = Color.FromArgb(133, 133, 123);

        internal static GraphicsPath Rounded(Rectangle box, int radius)
        {
            int d = Math.Max(2, radius * 2);
            var path = new GraphicsPath();
            path.AddArc(box.Left, box.Top, d, d, 180, 90);
            path.AddArc(box.Right - d, box.Top, d, d, 270, 90);
            path.AddArc(box.Right - d, box.Bottom - d, d, d, 0, 90);
            path.AddArc(box.Left, box.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        internal static Color TabColor(string tab)
        {
            switch (tab)
            {
                case "store": return Peach;
                case "lobby": case "account": return Sky;
                case "streams": return Orchid;
                case "library": return Sun;
                default: return Paper;
            }
        }
        static readonly PrivateFontCollection headings = new PrivateFontCollection(), controls = new PrivateFontCollection();
        static readonly IntPtr displayBytes, controlBytes;
        internal static readonly FontFamily Display, Interface;
        static readonly PrivateFontCollection bodyFonts = new PrivateFontCollection();
        static readonly IntPtr bodyBytes, gdiFont;
        internal static readonly FontFamily TextFace;
        [DllImport("gdi32.dll")] static extern IntPtr AddFontMemResourceEx(IntPtr data, uint bytes, IntPtr reserved, ref uint count);
        [DllImport("gdi32.dll")] static extern bool RemoveFontMemResourceEx(IntPtr handle);
        static IntPtr LoadFace(PrivateFontCollection fonts, string resource)
        {
            using (var stream = typeof(HostDesign).Assembly.GetManifestResourceStream(resource))
            using (var data = new BinaryReader(stream))
            {
                var bytes = data.ReadBytes(checked((int)stream.Length));
                var address = Marshal.AllocCoTaskMem(bytes.Length);
                Marshal.Copy(bytes, 0, address, bytes.Length);
                fonts.AddMemoryFont(address, bytes.Length);
                return address;
            }
        }
        static HostDesign()
        {
            var assembly = typeof(HostDesign).Assembly;
            displayBytes = LoadFace(headings,"showbase-display.ttf");
            controlBytes = LoadFace(controls,"showbase-control.ttf");
            Display = headings.Families[0];
            Interface = controls.Families[0];
            bodyBytes = LoadFace(bodyFonts,"showbase-text.ttf");
            TextFace = bodyFonts.Families[0];
            uint count = 0;
            using (var stream = assembly.GetManifestResourceStream("showbase-text.ttf"))
                gdiFont = AddFontMemResourceEx(bodyBytes, checked((uint)stream.Length), IntPtr.Zero, ref count);
        }

        internal static void Dispose()
        {
            if (gdiFont != IntPtr.Zero) RemoveFontMemResourceEx(gdiFont);
            TextFace.Dispose();
            bodyFonts.Dispose();
            Marshal.FreeCoTaskMem(bodyBytes);
            Display.Dispose();
            Interface.Dispose();
            headings.Dispose();
            controls.Dispose();
            Marshal.FreeCoTaskMem(displayBytes);
            Marshal.FreeCoTaskMem(controlBytes);
        }

        internal static void Title(Graphics g, string text, Rectangle bounds, int pixels, Color color, bool centered = false, bool button = false)
        {
            using (var face = new Font(button ? Interface : Display, pixels, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var brush = new SolidBrush(color))
            using (var format = new StringFormat {LineAlignment = StringAlignment.Center,
                Alignment = centered ? StringAlignment.Center : StringAlignment.Near, FormatFlags = StringFormatFlags.NoWrap, Trimming = StringTrimming.EllipsisCharacter})
                g.DrawString(text, face, brush, bounds, format);
        }
    }

    // Windows paints the caption and scroll bars itself, so the dark palette has to be requested from the system.
    internal static class DarkChrome
    {
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
        [DllImport("uxtheme.dll", CharSet = CharSet.Unicode)] static extern int SetWindowTheme(IntPtr window, string application, string ids);

        internal static void Caption(IntPtr window)
        {
            if (SystemInformation.HighContrast) return;
            int on = 1;
            try
            {
                // Attribute 20 is read since Windows 10 2004; builds 1809-1909 used 19. Older systems ignore both.
                if (DwmSetWindowAttribute(window, 20, ref on, sizeof(int)) != 0)
                    DwmSetWindowAttribute(window, 19, ref on, sizeof(int));
            }
            catch (DllNotFoundException) { }
            catch (EntryPointNotFoundException) { }
        }

        internal static void Scrollbars(Control control)
        {
            if (SystemInformation.HighContrast) return;
            EventHandler apply = delegate
            {
                try { SetWindowTheme(control.Handle, "DarkMode_Explorer", null); }
                catch (DllNotFoundException) { }
                catch (EntryPointNotFoundException) { }
            };
            control.HandleCreated += apply;
            if (control.IsHandleCreated) apply(control, EventArgs.Empty);
        }
    }
}
