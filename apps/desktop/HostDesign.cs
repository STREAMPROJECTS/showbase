using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace Showbase
{
    /// <summary>What stands in the window while the client loads.</summary>
    internal sealed class Splash : Control
    {
        readonly Image mark;
        internal Splash()
        {
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint, true);
            AccessibleRole = AccessibleRole.StaticText;
            AccessibleName = "Открываем Showbase";
            BackColor = Color.FromArgb(8, 8, 8);
            using (var stream = typeof(Splash).Assembly.GetManifestResourceStream("brand.png")) mark = new Bitmap(stream);
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            float scale = g.DpiX / 96f;
            int side = (int)(112 * scale), line = (int)(40 * scale), top = (Height - side - line) / 2;
            g.Clear(BackColor);
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(mark, new Rectangle((Width - side) / 2, top, side, side));
            HostDesign.Title(g, "Открываем Showbase…", new Rectangle(0, top + side + (int)(14 * scale), Width, line), (int)(17 * scale), Color.FromArgb(200, 200, 204), true, true);
        }
        protected override void Dispose(bool disposing)
        {
            if (disposing) mark.Dispose();
            base.Dispose(disposing);
        }
    }

    internal sealed class DarkCheckBox : CheckBox
    {
        bool hover;
        internal DarkCheckBox()
        {
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }
        protected override void OnMouseEnter(EventArgs e) { hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnPaint(PaintEventArgs e)
        {
            if (SystemInformation.HighContrast)
            {
                base.OnPaint(e);
                return;
            }
            var g = e.Graphics;
            g.Clear(BackColor);
            float scale = g.DpiX / 96f;
            int side = (int)Math.Round(18 * scale), gap = (int)Math.Round(9 * scale);
            var box = new Rectangle(1, (Height - side) / 2, side, side);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (var shape = HostDesign.Rounded(box, (int)Math.Round(4 * scale)))
            {
                if (Checked)
                {
                    using (var fill = new SolidBrush(Enabled ? HostWindow.Accent : HostDesign.Edge))
                        g.FillPath(fill, shape);
                    using (var mark = new Pen(HostDesign.Dark, Math.Max(2f, 2f * scale)) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                        g.DrawLines(mark, new[] {
                            new PointF(box.Left + side * .25f, box.Top + side * .53f),
                            new PointF(box.Left + side * .43f, box.Top + side * .70f),
                            new PointF(box.Left + side * .76f, box.Top + side * .31f) });
                }
                else
                {
                    using (var fill = new SolidBrush(HostWindow.Bg))
                        g.FillPath(fill, shape);
                    using (var edge = new Pen(hover && Enabled ? HostWindow.Ink : HostDesign.Edge, Math.Max(1f, scale)))
                        g.DrawPath(edge, shape);
                }
            }
            var label = new Rectangle(box.Right + gap, 0, Math.Max(0, Width - box.Right - gap), Height);
            var flags = TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix;
            TextRenderer.DrawText(g, Text, Font, label, Enabled ? ForeColor : HostWindow.Muted, flags);
            if (Focused && ShowFocusCues)
            {
                var size = TextRenderer.MeasureText(g, Text, Font, label.Size, flags);
                var ring = new Rectangle(label.Left - 3, (Height - size.Height) / 2 - 2, Math.Min(label.Width, size.Width + 6), size.Height + 4);
                using (var edge = new Pen(HostWindow.Accent, Math.Max(1f, scale)))
                    g.DrawRectangle(edge, ring);
            }
        }
    }

    internal sealed class DarkComboBox : ComboBox
    {
        const int WmPaint = 0x000F;
        internal DarkComboBox(Font face)
        {
            Font = face;
            DropDownStyle = ComboBoxStyle.DropDownList;
            if (SystemInformation.HighContrast) return;
            // The system draws a light field and button for a list; owner drawing is the only way to recolour them.
            DrawMode = DrawMode.OwnerDrawFixed;
            FlatStyle = FlatStyle.Flat;
            BackColor = HostWindow.Card;
            ForeColor = HostWindow.Ink;
            ItemHeight = face.Height + 8;
        }
        protected override void OnDrawItem(DrawItemEventArgs e)
        {
            if (DrawMode == DrawMode.Normal)
            {
                base.OnDrawItem(e);
                return;
            }
            bool chosen = (e.State & DrawItemState.ComboBoxEdit) == 0 && (e.State & DrawItemState.Selected) != 0;
            using (var fill = new SolidBrush(chosen ? HostWindow.Accent : BackColor))
                e.Graphics.FillRectangle(fill, e.Bounds);
            if (e.Index < 0) return;
            TextRenderer.DrawText(e.Graphics, GetItemText(Items[e.Index]), Font, new Rectangle(e.Bounds.Left + 6, e.Bounds.Top, e.Bounds.Width - 8, e.Bounds.Height),
                chosen ? HostDesign.Dark : Enabled ? ForeColor : HostWindow.Muted,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        }
        protected override void WndProc(ref Message m)
        {
            base.WndProc(ref m);
            if (m.Msg != WmPaint || DrawMode == DrawMode.Normal) return;
            using (var g = Graphics.FromHwnd(Handle))
            {
                int button = SystemInformation.VerticalScrollBarWidth;
                var area = new Rectangle(Width - button - 1, 1, button, Height - 2);
                using (var fill = new SolidBrush(BackColor))
                    g.FillRectangle(fill, area);
                float x = area.Left + area.Width / 2f, y = Height / 2f, arm = Math.Max(3f, button / 4.5f);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                using (var chevron = new Pen(Enabled ? ForeColor : HostWindow.Muted, Math.Max(1.5f, arm / 2.4f)) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round })
                    g.DrawLines(chevron, new[] { new PointF(x - arm, y - arm / 2), new PointF(x, y + arm / 2), new PointF(x + arm, y - arm / 2) });
                g.SmoothingMode = SmoothingMode.None;
                using (var edge = new Pen(Focused ? HostWindow.Accent : HostDesign.Edge))
                    g.DrawRectangle(edge, 0, 0, Width - 1, Height - 1);
            }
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

