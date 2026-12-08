using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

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

    internal sealed class WorkspacePanel : FlowLayoutPanel
    {
        internal bool GroupActions;
        protected override void OnPaintBackground(PaintEventArgs e)
        {
            base.OnPaintBackground(e);
            if (!GroupActions || SystemInformation.HighContrast || Controls.Count < 2) return;
            var first = Controls[1];
            var last = Controls[Controls.Count-1];
            var bounds = new Rectangle(first.Left - 12, first.Top - 8, Math.Max(24,ClientSize.Width - Padding.Horizontal + 24),
                Math.Max(24, last.Bottom - first.Top + 24));
            using (var fill = new SolidBrush(HostWindow.Side))
            using (var border = new Pen(Color.FromArgb(61,61,64)))
            using (var path = new GraphicsPath())
            {
                int d = 20;
                path.AddArc(bounds.Left,bounds.Top,d,d,180,90);
                path.AddArc(bounds.Right-d,bounds.Top,d,d,270,90);
                path.AddArc(bounds.Right-d,bounds.Bottom-d,d,d,0,90);
                path.AddArc(bounds.Left,bounds.Bottom-d,d,d,90,90);
                path.CloseFigure();
                e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
                e.Graphics.FillPath(fill,path);
                e.Graphics.DrawPath(border,path);
            }
        }
    }

    internal sealed class SectionHeader : Control
    {
        readonly string title, description;
        readonly bool paper;
        internal SectionHeader(string title, string description, bool paper)
        {
            this.title = title;
            this.description = description;
            this.paper = paper;
            AccessibleRole = AccessibleRole.StaticText;
            AccessibleName = title + (description.Length == 0 ? "" : ". " + description);
            DoubleBuffered = true;
            ResizeRedraw = true;
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            var foreground = SystemInformation.HighContrast ? SystemColors.WindowText : HostDesign.Paper;
            g.Clear(SystemInformation.HighContrast ? SystemColors.Window : HostWindow.Bg);
            int pad = 4;
            int labelHeight = description.Length == 0 ? 0 : Height / 3;
            HostDesign.Title(g, title, new Rectangle(pad, 0, Width-pad*2, Height-labelHeight), Math.Min(Height/2, (int)(36*g.DpiY/96)), foreground, paper);
            if (labelHeight != 0)
                TextRenderer.DrawText(g, description, Font, new Rectangle(pad, Height-labelHeight-4, Width-pad*2, labelHeight),
                    SystemInformation.HighContrast ? foreground : HostWindow.Subtitle, (paper ? TextFormatFlags.HorizontalCenter : TextFormatFlags.Left) |
                    TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        }
    }
}

