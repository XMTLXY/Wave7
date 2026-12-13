// xmenu.exe: shows a real Windows (Win32) drop-down menu for Wave7's menus
// bar and WMP-look command bar, since Electron draws its own menus rather than Windows'
// themed ones.
//
// Usage: xmenu.exe <x> <y>   (screen pixels: the menu's top-left corner)
// The menu comes on stdin as UTF-8 lines of "depth<TAB>id<TAB>flags<TAB>text", where flags
// may hold s (separator), d (disabled), c (checked), r (radio) and u (has a submenu that
// follows at depth + 1); text may carry "\t<accelerator>". The chosen item's id (0 for
// none) is written to stdout.
//
// xmenu.exe --about <x> <y> <width> <height> <icon.ico> <name> <version> <description>
//   <credit> <url> shows the About box centred on that window rectangle (screen pixels).
//
// Build (from this folder): %WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
//   /nologo /target:winexe /r:System.Drawing.dll /r:System.Windows.Forms.dll
//   /out:..\app\native\xmenu.exe xmenu.cs
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

static class XMenu
{
    const uint MF_GRAYED = 0x1, MF_CHECKED = 0x8, MF_POPUP = 0x10, MF_SEPARATOR = 0x800;
    const uint MIIM_FTYPE = 0x100, MFT_RADIOCHECK = 0x200;
    const uint TPM_NONOTIFY = 0x80, TPM_RETURNCMD = 0x100;

    [StructLayout(LayoutKind.Sequential)]
    struct MENUITEMINFO
    {
        public uint cbSize, fMask, fType, fState, wID;
        public IntPtr hSubMenu, hbmpChecked, hbmpUnchecked, dwItemData, dwTypeData;
        public uint cch;
        public IntPtr hbmpItem;
    }

    [DllImport("user32.dll")] static extern IntPtr CreatePopupMenu();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool AppendMenu(IntPtr menu, uint flags, UIntPtr id, string text);
    [DllImport("user32.dll")] static extern bool SetMenuItemInfo(IntPtr menu, uint item, bool byPosition, ref MENUITEMINFO info);
    [DllImport("user32.dll")] static extern int TrackPopupMenuEx(IntPtr menu, uint flags, int x, int y, IntPtr owner, IntPtr options);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr w, IntPtr l);

    // The .ico frame nearest `size` (preferring larger ones, scaled down), as an image. The
    // Wave7 icon's frames are PNG-compressed, which System.Drawing.Icon can't read on older
    // .NET, so PNG frames are loaded as images directly.
    static System.Drawing.Image IconImage(string path, int size)
    {
        byte[] ico = File.ReadAllBytes(path);
        int count = BitConverter.ToUInt16(ico, 4), best = -1, bestW = 0;
        for (int i = 0; i < count; i++)
        {
            int w = ico[6 + i * 16]; if (w == 0) w = 256;
            bool better = best < 0 || (w >= size && (bestW < size || w < bestW)) || (bestW < size && w > bestW);
            if (better) { best = i; bestW = w; }
        }
        int e = 6 + best * 16;
        int len = BitConverter.ToInt32(ico, e + 8), off = BitConverter.ToInt32(ico, e + 12);
        if (ico[off] == 0x89 && ico[off + 1] == 'P')   // PNG frame
            return System.Drawing.Image.FromStream(new MemoryStream(ico, off, len));
        using (var icon = new System.Drawing.Icon(path, size, size)) return icon.ToBitmap();
    }

    // A plain Windows About box: the app icon, its name in bold, version, description,
    // credit and a link, with OK at the bottom right.
    static void ShowAbout(string[] a)
    {
        Application.EnableVisualStyles();
        var owner = new System.Drawing.Rectangle(int.Parse(a[1]), int.Parse(a[2]), int.Parse(a[3]), int.Parse(a[4]));
        string iconPath = a[5], name = a[6], version = a[7], description = a[8], credit = a[9], url = a[10];
        var font = new System.Drawing.Font("Segoe UI", 9f);
        var form = new Form
        {
            Text = "About " + name, Font = font, FormBorderStyle = FormBorderStyle.FixedDialog,
            MaximizeBox = false, MinimizeBox = false, ShowInTaskbar = false, StartPosition = FormStartPosition.Manual,
            ClientSize = new System.Drawing.Size(380, 196), TopMost = true,
        };
        form.Location = new System.Drawing.Point(owner.X + (owner.Width - form.Width) / 2, owner.Y + (owner.Height - form.Height) / 2);

        var picture = new PictureBox { Location = new System.Drawing.Point(20, 20), Size = new System.Drawing.Size(64, 64), SizeMode = PictureBoxSizeMode.Zoom };
        try
        {
            if (File.Exists(iconPath)) picture.Image = IconImage(iconPath, 64);
        }
        catch (Exception) { /* no icon */ }
        form.ShowIcon = false;

        int left = 100, width = form.ClientSize.Width - left - 20;
        var title = new Label { Text = name, Font = new System.Drawing.Font("Segoe UI", 14f, System.Drawing.FontStyle.Bold), Location = new System.Drawing.Point(left - 3, 16), AutoSize = true };
        var ver = new Label { Text = "Version " + version, Location = new System.Drawing.Point(left, 48), AutoSize = true };
        var desc = new Label { Text = description, Location = new System.Drawing.Point(left, 74), Size = new System.Drawing.Size(width, 34) };
        var by = new Label { Text = credit, Location = new System.Drawing.Point(left, 116), AutoSize = true };
        // Plain black text like the rest, underlined on hover, still clickable.
        var link = new LinkLabel
        {
            Text = url, Location = new System.Drawing.Point(left, 132), AutoSize = true,
            LinkBehavior = LinkBehavior.HoverUnderline, LinkColor = System.Drawing.SystemColors.ControlText,
            ActiveLinkColor = System.Drawing.SystemColors.ControlText, VisitedLinkColor = System.Drawing.SystemColors.ControlText,
        };
        link.LinkClicked += (s, e) => System.Diagnostics.Process.Start(url);
        var ok = new Button { Text = "OK", DialogResult = DialogResult.OK, Size = new System.Drawing.Size(75, 23) };
        ok.Location = new System.Drawing.Point(form.ClientSize.Width - ok.Width - 12, form.ClientSize.Height - ok.Height - 12);
        form.AcceptButton = ok;
        form.CancelButton = ok;
        form.Controls.AddRange(new Control[] { picture, title, ver, desc, by, link, ok });
        form.Shown += (s, e) => { SetForegroundWindow(form.Handle); ok.Focus(); };
        form.ShowDialog();
    }

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length == 11 && args[0] == "--about") { ShowAbout(args); return; }
        int x = int.Parse(args[0]), y = int.Parse(args[1]);
        string input = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8).ReadToEnd();

        // Menus nest by depth: each line goes into the latest menu one level up.
        var menus = new IntPtr[16];
        menus[0] = CreatePopupMenu();
        foreach (string raw in input.Split('\n'))
        {
            string line = raw.TrimEnd('\r');
            if (line.Length == 0) continue;
            string[] f = line.Split(new[] { '\t' }, 4);
            int depth = int.Parse(f[0]);
            uint id = uint.Parse(f[1]);
            string flags = f[2], text = f.Length > 3 ? f[3] : "";
            IntPtr parent = menus[depth];
            if (flags.Contains("s")) { AppendMenu(parent, MF_SEPARATOR, UIntPtr.Zero, null); continue; }
            uint mf = (flags.Contains("d") ? MF_GRAYED : 0) | (flags.Contains("c") ? MF_CHECKED : 0);
            if (flags.Contains("u"))
            {
                IntPtr sub = CreatePopupMenu();
                AppendMenu(parent, mf | MF_POPUP, (UIntPtr)(ulong)sub.ToInt64(), text);
                menus[depth + 1] = sub;
                continue;
            }
            AppendMenu(parent, mf, (UIntPtr)id, text);
            if (flags.Contains("r"))
            {
                var info = new MENUITEMINFO { cbSize = (uint)Marshal.SizeOf(typeof(MENUITEMINFO)), fMask = MIIM_FTYPE, fType = MFT_RADIOCHECK };
                SetMenuItemInfo(parent, id, false, ref info);
            }
        }

        // A menu needs a foreground window of this process to own it (and to close when the
        // user clicks elsewhere): an invisible 1x1 one at the menu's corner.
        Application.EnableVisualStyles();
        var owner = new Form
        {
            ShowInTaskbar = false, FormBorderStyle = FormBorderStyle.None, StartPosition = FormStartPosition.Manual,
            Location = new System.Drawing.Point(x, y), Size = new System.Drawing.Size(1, 1), Opacity = 0, TopMost = true,
        };
        owner.Show();
        SetForegroundWindow(owner.Handle);
        int chosen = TrackPopupMenuEx(menus[0], TPM_RETURNCMD | TPM_NONOTIFY, x, y, owner.Handle, IntPtr.Zero);
        PostMessage(owner.Handle, 0, IntPtr.Zero, IntPtr.Zero);

        byte[] result = Encoding.ASCII.GetBytes(chosen.ToString());
        using (Stream stdout = Console.OpenStandardOutput()) stdout.Write(result, 0, result.Length);
    }
}
