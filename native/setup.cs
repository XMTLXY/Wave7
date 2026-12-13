// Wave7 Setup and Wave7 Portable: one small program, built twice with different packed files.
//
//   Setup.exe [/S] [/D=<folder>]   installs the files packed into it (a Back/Next wizard; see
//                                  --pack); /S without any windows, /D= into <folder>
//   Uninstall.exe /uninstall [/S]  removes Wave7 (Setup copies itself, without the packed
//                                  files, into the install folder as Uninstall.exe); /S
//                                  without asking, keeping the user's settings and sign-ins
//   Wave7-Portable.exe [args]      (built with --pack-portable) unpacks Wave7 once into
//                                  %LOCALAPPDATA%\Wave7\Portable\<version-id> and starts it
//                                  from there; later starts skip the unpacking. The folder
//                                  is kept (not a temp folder) because the DRM signature that
//                                  "Wave7 DRM Setup" makes must stay next to Wave7.exe.
//   Setup.exe --pack <dir> <version> <out.exe>            build step: the installer
//   Setup.exe --pack-portable <dir> <version> <out.exe>   build step: the portable exe
//   Setup.exe --zip-source <repo> <name> <out.zip>        optional: a source code zip (files
//                                  under <name>\, skipping dist, vendor, release, .git); the
//                                  build doesn't use it, as GitHub adds one to each Release
//
// Packed files follow the program as one gzip stream of records (int32 path length, UTF-8
// path, int64 size, bytes; a zero path length ends it), then an 8-byte offset of that
// stream and the 8-byte marker "WAVE7PAY". The first three records are ".version", ".size"
// (total bytes, for "Space required") and ".mode" ("setup" or "portable").
//
// Shortcuts carry Wave7's AppUserModelID (the app sets the same one), so a pinned taskbar
// button and the running window share one button.
//
// Build: %WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe /nologo /target:winexe
//   /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.IO.Compression.dll
//   /win32icon:..\app\icon.ico /win32manifest:setup.manifest /out:Setup.exe setup.cs
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

static class Setup
{
    const string AppName = "Wave7";
    const string Publisher = "XMTLXY";
    const string ExeName = "Wave7.exe";
    const string DrmScript = "Wave7 DRM Setup.cmd";
    const string AppUserModelId = "XMTLXY.Wave7";   // must match app.setAppUserModelId in main.js
    const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Wave7";
    static readonly byte[] Marker = Encoding.ASCII.GetBytes("WAVE7PAY");

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            if (args.Length == 4 && args[0] == "--pack") { Pack(args[1], args[2], args[3], "setup"); return 0; }
            if (args.Length == 4 && args[0] == "--pack-portable") { Pack(args[1], args[2], args[3], "portable"); return 0; }
            if (args.Length == 4 && args[0] == "--zip-source") { ZipSource(args[1], args[2], args[3]); return 0; }
            Application.EnableVisualStyles();
            silent = Array.Exists(args, a => a.Equals("/S", StringComparison.OrdinalIgnoreCase));
            string dirArg = Array.Find(args, a => a.StartsWith("/D=", StringComparison.OrdinalIgnoreCase));
            if (args.Length >= 1 && args[0].Equals("/uninstall", StringComparison.OrdinalIgnoreCase)) { Uninstall(); return 0; }
            long offset = PayloadOffset(SelfPath());
            if (offset < 0)
            {
                Tell("This copy of Setup has no Wave7 files in it. Download it again.", MessageBoxIcon.Error);
                return 1;
            }
            Header head = ReadHeader(offset);
            if (head.Mode == "portable") { silent = false; return RunPortable(offset, head, args); }
            if (silent)
            {
                string dir = dirArg != null ? dirArg.Substring(3).Trim('"') : DefaultInstallDir();
                CloseRunningApp(null, dir);
                Install(offset, head.Version, dir, true, TaskbarPinSupported(), true, p => { });
                return 0;
            }
            Application.Run(new InstallForm(offset, head));
            return 0;
        }
        catch (Exception e)
        {
            if (args.Length > 0 && args[0].StartsWith("--")) { Console.Error.WriteLine(e); return 1; }
            if (silent) return 1;
            MessageBox.Show(e.Message, AppName + " Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    static bool silent;

    static string SelfPath() { return Assembly.GetExecutingAssembly().Location; }

    static void Tell(string text, MessageBoxIcon icon)
    {
        if (!silent) MessageBox.Show(text, AppName + " Setup", MessageBoxButtons.OK, icon);
    }

    // ---- build step -----------------------------------------------------------------

    static void Pack(string dir, string version, string outExe, string mode)
    {
        dir = Path.GetFullPath(dir);
        string[] files = Directory.GetFiles(dir, "*", SearchOption.AllDirectories);
        long total = 0;
        foreach (string f in files) total += new FileInfo(f).Length;
        byte[] stub = File.ReadAllBytes(SelfPath());
        using (var output = new FileStream(outExe, FileMode.Create, FileAccess.Write))
        {
            output.Write(stub, 0, stub.Length);
            using (var gz = new GZipStream(output, CompressionLevel.Optimal, true))
            {
                WriteRecord(gz, ".version", Encoding.UTF8.GetBytes(version));
                WriteRecord(gz, ".size", Encoding.UTF8.GetBytes(total.ToString()));
                WriteRecord(gz, ".mode", Encoding.UTF8.GetBytes(mode));
                foreach (string file in files)
                {
                    string rel = file.Substring(dir.Length).TrimStart('\\');
                    WriteRecord(gz, rel, File.ReadAllBytes(file));
                }
                gz.Write(BitConverter.GetBytes(0), 0, 4);
            }
            output.Write(BitConverter.GetBytes((long)stub.Length), 0, 8);
            output.Write(Marker, 0, Marker.Length);
        }
    }

    // The source code download: every repo file under a "<name>\" folder, like GitHub's own
    // "Source code (zip)", without build output or downloads.
    static void ZipSource(string repo, string name, string outZip)
    {
        repo = Path.GetFullPath(repo).TrimEnd('\\');
        string[] skip = { "dist", "vendor", "release", ".git" };
        if (File.Exists(outZip)) File.Delete(outZip);
        using (var fs = new FileStream(outZip, FileMode.Create, FileAccess.Write))
        using (var zip = new ZipArchive(fs, ZipArchiveMode.Create))
        {
            foreach (string file in Directory.GetFiles(repo, "*", SearchOption.AllDirectories))
            {
                string rel = file.Substring(repo.Length + 1);
                string top = rel.Split('\\')[0];
                if (Array.Exists(skip, s => s.Equals(top, StringComparison.OrdinalIgnoreCase)) && rel.Contains("\\")) continue;
                ZipArchiveEntry entry = zip.CreateEntry(name + "/" + rel.Replace('\\', '/'), CompressionLevel.Optimal);
                entry.LastWriteTime = File.GetLastWriteTime(file);
                using (Stream to = entry.Open()) using (Stream from = File.OpenRead(file)) from.CopyTo(to);
            }
        }
    }

    static void WriteRecord(Stream s, string path, byte[] data)
    {
        byte[] name = Encoding.UTF8.GetBytes(path);
        s.Write(BitConverter.GetBytes(name.Length), 0, 4);
        s.Write(name, 0, name.Length);
        s.Write(BitConverter.GetBytes((long)data.Length), 0, 8);
        s.Write(data, 0, data.Length);
    }

    // ---- reading the packed files ---------------------------------------------------

    static long PayloadOffset(string exe)
    {
        using (var fs = File.OpenRead(exe))
        {
            if (fs.Length < 16) return -1;
            var tail = new byte[16];
            fs.Seek(-16, SeekOrigin.End);
            ReadFully(fs, tail, 16);
            for (int i = 0; i < 8; i++) if (tail[8 + i] != Marker[i]) return -1;
            return BitConverter.ToInt64(tail, 0);
        }
    }

    static void ReadFully(Stream s, byte[] buf, int count)
    {
        int got = 0;
        while (got < count)
        {
            int n = s.Read(buf, got, count - got);
            if (n <= 0) throw new EndOfStreamException("The download is damaged. Download it again.");
            got += n;
        }
    }

    sealed class Header { public string Version = ""; public long Size; public string Mode = "setup"; }

    static Header ReadHeader(long offset)
    {
        var h = new Header();
        using (var fs = File.OpenRead(SelfPath()))
        {
            fs.Seek(offset, SeekOrigin.Begin);
            using (var gz = new GZipStream(fs, CompressionMode.Decompress))
            {
                for (int i = 0; i < 3; i++)
                {
                    string path; byte[] data;
                    if (!ReadRecord(gz, out path, out data)) break;
                    string value = Encoding.UTF8.GetString(data);
                    if (path == ".version") h.Version = value;
                    else if (path == ".size") long.TryParse(value, out h.Size);
                    else if (path == ".mode") h.Mode = value;
                }
            }
        }
        return h;
    }

    static bool ReadRecord(Stream s, out string path, out byte[] data)
    {
        var len = new byte[8];
        ReadFully(s, len, 4);
        int nameLength = BitConverter.ToInt32(len, 0);
        path = null; data = null;
        if (nameLength == 0) return false;
        var name = new byte[nameLength];
        ReadFully(s, name, nameLength);
        path = Encoding.UTF8.GetString(name);
        ReadFully(s, len, 8);
        data = new byte[BitConverter.ToInt64(len, 0)];
        ReadFully(s, data, data.Length);
        return true;
    }

    // Unpacks every file into `dir`, reporting progress (0-100) as it goes.
    static void Extract(long offset, string dir, Action<int> progress)
    {
        using (var fs = File.OpenRead(SelfPath()))
        {
            fs.Seek(offset, SeekOrigin.Begin);
            long end = fs.Length - 16;
            using (var gz = new GZipStream(fs, CompressionMode.Decompress))
            {
                string path; byte[] data;
                while (ReadRecord(gz, out path, out data))
                {
                    if (path.StartsWith(".") && path.IndexOf('\\') < 0) continue;   // .version/.size/.mode
                    string target = Path.GetFullPath(Path.Combine(dir, path));
                    if (!target.StartsWith(dir, StringComparison.OrdinalIgnoreCase)) throw new IOException("Bad path in the download: " + path);
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    File.WriteAllBytes(target, data);
                    progress((int)(100 * (fs.Position - offset) / Math.Max(1, end - offset)));
                }
            }
        }
    }

    // ---- portable ---------------------------------------------------------------------

    // Unpacks into a folder named after the version and this file's size (so a rebuilt
    // download unpacks afresh), the first time only, then starts Wave7 from it.
    static int RunPortable(long offset, Header head, string[] args)
    {
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), AppName + @"\Portable");
        string dir = Path.Combine(root, head.Version + "-" + new FileInfo(SelfPath()).Length.ToString("x"));
        string doneMark = Path.Combine(dir, ".unpacked");
        if (!CheckVxKex(null)) return 1;
        if (!File.Exists(doneMark))
        {
            var form = new UnpackForm(offset, dir, head.Version);
            Application.Run(form);
            if (!form.Ok) return 1;
            File.WriteAllText(doneMark, head.Version);
            // Older unpacked versions are no longer needed (best effort: one may be running).
            foreach (string old in Directory.GetDirectories(root))
                if (!old.Equals(dir, StringComparison.OrdinalIgnoreCase)) { try { Directory.Delete(old, true); } catch (Exception) { } }
        }
        var sb = new StringBuilder();
        foreach (string a in args) sb.Append(sb.Length > 0 ? " " : "").Append('"').Append(a.Replace("\"", "\\\"")).Append('"');
        StartWave7(dir, sb.ToString());
        return 0;
    }

    // Starts Wave7 without any Windows compatibility mode this program may have been given
    // (__COMPAT_LAYER is inherited by child processes). On Windows 7/8 it goes through VxKex's
    // loader: Wave7's engine is built for Windows 10 and Windows 7/8 won't start it directly.
    static void StartWave7(string dir, string args)
    {
        string exe = Path.Combine(dir, ExeName);
        bool viaLoader = OldWindows() && File.Exists(VxKexLoader());
        var psi = viaLoader
            ? new ProcessStartInfo(VxKexLoader(), Quote(exe) + (args.Length > 0 ? " " + args : ""))
            : new ProcessStartInfo(exe, args);
        psi.WorkingDirectory = dir;
        psi.UseShellExecute = false;
        psi.EnvironmentVariables.Remove("__COMPAT_LAYER");
        Process.Start(psi);
    }

    static string Quote(string s) { return "\"" + s + "\""; }

    static string VxKexLoader()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"VxKex\VxKexLdr.exe");
    }

    // On Windows 7/8 without VxKex, Wave7 can't start: say so (with a link) and return false.
    static bool CheckVxKex(IWin32Window owner)
    {
        if (!OldWindows() || File.Exists(VxKexLoader())) return true;
        if (MessageBox.Show(owner,
                "Wave7 needs VxKex on Windows 7, 8 and 8.1.\n\nVxKex is a free add-on that gives older Windows the newer "
                + "functions Wave7 uses. Install it first (Windows 8 / 8.1: VxKex-NEXT), then run this again.\n\n"
                + "Open the VxKex download page now?",
                AppName, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) == DialogResult.Yes)
            Process.Start("https://github.com/i486/vxkex");
        return false;
    }

    sealed class UnpackForm : Form
    {
        public bool Ok;
        public UnpackForm(long offset, string dir, string version)
        {
            Text = AppName + " " + version;
            Font = new Font("Segoe UI", 9f);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false; MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(380, 96);
            try { Icon = Icon.ExtractAssociatedIcon(SelfPath()); } catch (Exception) { }
            var label = new Label { Text = "Getting Wave7 ready. This only happens the first time...", Location = new Point(16, 18), AutoSize = true };
            var bar = new ProgressBar { Location = new Point(16, 50), Size = new Size(348, 18) };
            Controls.AddRange(new Control[] { label, bar });
            Shown += delegate
            {
                var worker = new Thread(delegate ()
                {
                    try
                    {
                        if (Directory.Exists(dir)) Directory.Delete(dir, true);   // a half-finished earlier try
                        Directory.CreateDirectory(dir);
                        Extract(offset, Path.GetFullPath(dir).TrimEnd('\\') + "\\", p => BeginInvoke((Action)(() => bar.Value = Math.Min(100, Math.Max(0, p)))));
                        Ok = true;
                        BeginInvoke((Action)Close);
                    }
                    catch (Exception e)
                    {
                        BeginInvoke((Action)(() =>
                        {
                            MessageBox.Show(this, "Wave7 couldn't be unpacked:\n\n" + e.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
                            Close();
                        }));
                    }
                });
                worker.IsBackground = true;
                worker.Start();
            };
        }
    }

    // ---- install --------------------------------------------------------------------

    static string DefaultInstallDir()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Wave7");
    }
    static string StartMenuDir() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), AppName); }
    static string DesktopShortcut() { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), AppName + ".lnk"); }
    static string PinnedShortcut()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            @"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\" + AppName + ".lnk");
    }

    // Windows 7, 8 or 8.1 (not 10/11), read from the registry: Windows 10+ has
    // CurrentMajorVersionNumber, and the reported version can be faked by compatibility modes.
    static bool OldWindows()
    {
        using (RegistryKey k = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
        {
            object major = k == null ? null : k.GetValue("CurrentMajorVersionNumber");
            return !(major is int && (int)major >= 10);
        }
    }

    // Windows 7, 8 and 8.1 let a program pin itself ("taskbarpin" verb); Windows 10 and 11 don't.
    static bool TaskbarPinSupported() { return OldWindows(); }

    // Asks to close Wave7 if it's running from `dir` (other copies are left alone); false
    // if the user said no. Silent mode closes it without asking.
    static bool CloseRunningApp(IWin32Window owner, string dir)
    {
        string prefix = Path.GetFullPath(dir).TrimEnd('\\') + "\\";
        var running = new System.Collections.Generic.List<Process>();
        foreach (Process p in Process.GetProcessesByName("Wave7"))
        {
            try { if (p.MainModule.FileName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) running.Add(p); }
            catch (Exception) { /* exited, or not ours to inspect */ }
        }
        if (running.Count == 0) return true;
        if (!silent && MessageBox.Show(owner, "Wave7 is running. Close it and continue?", AppName + " Setup",
                MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return false;
        foreach (Process p in running) { try { p.Kill(); p.WaitForExit(5000); } catch (Exception) { /* already gone */ } }
        Thread.Sleep(500);
        return true;
    }

    static string Sha256(string file)
    {
        using (var fs = File.OpenRead(file)) using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(fs));
    }

    static void Install(long offset, string version, string dir, bool desktop, bool taskbar, bool startMenu, Action<int> progress)
    {
        dir = Path.GetFullPath(dir).TrimEnd('\\');
        string exe = Path.Combine(dir, ExeName);
        string sig = exe + ".sig";

        // Updating: the DRM signature a user made with "Wave7 DRM Setup" still fits if
        // the program file itself hasn't changed, so keep it.
        string oldExeHash = null; byte[] oldSig = null;
        if (File.Exists(exe))
        {
            oldExeHash = Sha256(exe);
            if (File.Exists(sig)) oldSig = File.ReadAllBytes(sig);
            foreach (string sub in Directory.GetDirectories(dir)) Directory.Delete(sub, true);
            foreach (string f in Directory.GetFiles(dir)) File.Delete(f);
        }
        Directory.CreateDirectory(dir);
        Extract(offset, dir + "\\", progress);
        if (oldSig != null && oldExeHash == Sha256(exe)) File.WriteAllBytes(sig, oldSig);

        // Uninstall.exe: this program without the packed files.
        string uninstaller = Path.Combine(dir, "Uninstall.exe");
        using (var self = File.OpenRead(SelfPath()))
        using (var outFile = new FileStream(uninstaller, FileMode.Create, FileAccess.Write))
        {
            var buf = new byte[offset];
            ReadFully(self, buf, (int)offset);
            outFile.Write(buf, 0, buf.Length);
        }

        const string blurb = "Apple Music and Spotify in the style of Windows Media Player 12";
        string menu = StartMenuDir();
        if (Directory.Exists(menu)) Directory.Delete(menu, true);
        if (startMenu)
        {
            Directory.CreateDirectory(menu);
            AppShortcut(Path.Combine(menu, AppName + ".lnk"), exe, dir, blurb);
            Shortcut(Path.Combine(menu, "Wave7 DRM Setup.lnk"), Path.Combine(dir, DrmScript), "", dir,
                "One-time setup so Apple Music and Spotify songs can play (castLabs EVS signing)", false, null);
            Shortcut(Path.Combine(menu, "Uninstall Wave7.lnk"), uninstaller, "/uninstall", dir, "Remove Wave7", false, null);
        }
        if (desktop) AppShortcut(DesktopShortcut(), exe, dir, blurb);
        else if (File.Exists(DesktopShortcut())) File.Delete(DesktopShortcut());
        if (File.Exists(PinnedShortcut()))
        {
            // Already pinned (e.g. by an earlier version): rewrite it, so it starts this
            // version the right way (through VxKex on Windows 7/8).
            AppShortcut(PinnedShortcut(), exe, dir, blurb);
        }
        else if (taskbar)
        {
            // Pinning copies a shortcut into the taskbar; this one (kept in the install
            // folder) carries the AppUserModelID so it merges with the running window.
            AppShortcut(Path.Combine(dir, AppName + ".lnk"), exe, dir, blurb);
            ShellVerb(dir, AppName + ".lnk", "taskbarpin");
        }

        long size = 0;
        foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) size += new FileInfo(f).Length;
        using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallKey))
        {
            key.SetValue("DisplayName", AppName);
            key.SetValue("DisplayVersion", version);
            key.SetValue("Publisher", Publisher);
            key.SetValue("DisplayIcon", exe);
            key.SetValue("InstallLocation", dir);
            key.SetValue("UninstallString", "\"" + uninstaller + "\" /uninstall");
            key.SetValue("URLInfoAbout", "https://github.com/XMTLXY/Wave7");
            key.SetValue("EstimatedSize", (int)(size / 1024), RegistryValueKind.DWord);
            key.SetValue("NoModify", 1, RegistryValueKind.DWord);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
        progress(100);
    }

    // Runs a shell verb ("taskbarpin" / "taskbarunpin") on a file, as Explorer's menu would.
    static void ShellVerb(string folder, string file, string verb)
    {
        try
        {
            Type shellType = Type.GetTypeFromProgID("Shell.Application");
            object shell = Activator.CreateInstance(shellType);
            object ns = shellType.InvokeMember("NameSpace", BindingFlags.InvokeMethod, null, shell, new object[] { folder });
            if (ns == null) return;
            object item = ns.GetType().InvokeMember("ParseName", BindingFlags.InvokeMethod, null, ns, new object[] { file });
            if (item != null) item.GetType().InvokeMember("InvokeVerb", BindingFlags.InvokeMethod, null, item, new object[] { verb });
        }
        catch (Exception) { /* not supported on this Windows */ }
    }

    // ---- shortcuts (IShellLink, so the AppUserModelID can be set) -----------------------

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder file, int cch, IntPtr findData, uint flags);
        void GetIDList(out IntPtr pidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder name, int cch);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder dir, int cch);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string dir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder args, int cch);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
        void GetHotkey(out short hotkey);
        void SetHotkey(short hotkey);
        void GetShowCmd(out int showCmd);
        void SetShowCmd(int showCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int cch, out int icon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int icon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string path, uint reserved);
        void Resolve(IntPtr hwnd, uint flags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string file);
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore
    {
        void GetCount(out uint count);
        void GetAt(uint index, out PropertyKey key);
        void GetValue(ref PropertyKey key, out PropVariant value);
        void SetValue(ref PropertyKey key, ref PropVariant value);
        void Commit();
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    struct PropertyKey { public Guid FormatId; public uint PropertyId; }

    // PROPVARIANT holding a string (VT_LPWSTR); 24 bytes like the real one on 64-bit.
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    struct PropVariant { [FieldOffset(0)] public ushort Type; [FieldOffset(8)] public IntPtr Value; }

    // A shortcut that starts Wave7: on Windows 7/8 through VxKex's loader (Windows 7/8 won't
    // start Wave7.exe directly), still showing Wave7's own icon.
    static void AppShortcut(string lnk, string exe, string dir, string description)
    {
        if (OldWindows() && File.Exists(VxKexLoader()))
            Shortcut(lnk, VxKexLoader(), Quote(exe), dir, description, true, exe);
        else
            Shortcut(lnk, exe, "", dir, description, true, null);
    }

    static void Shortcut(string lnk, string target, string args, string workDir, string description, bool appId, string icon)
    {
        var link = (IShellLinkW)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
        link.SetPath(target);
        link.SetArguments(args);
        link.SetWorkingDirectory(workDir);
        link.SetDescription(description);
        if (icon != null) link.SetIconLocation(icon, 0);
        if (appId)
        {
            // PKEY_AppUserModel_ID
            var key = new PropertyKey { FormatId = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), PropertyId = 5 };
            var value = new PropVariant { Type = 31, Value = Marshal.StringToCoTaskMemUni(AppUserModelId) };
            try
            {
                var store = (IPropertyStore)link;
                store.SetValue(ref key, ref value);
                store.Commit();
            }
            finally { Marshal.FreeCoTaskMem(value.Value); }
        }
        ((IPersistFile)link).Save(lnk, true);
        Marshal.ReleaseComObject(link);
    }

    // ---- uninstall --------------------------------------------------------------------

    static void Uninstall()
    {
        string title = "Uninstall " + AppName;
        if (!silent && MessageBox.Show("Remove Wave7 from this computer?", title, MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
        string dir = Path.GetDirectoryName(SelfPath());
        if (!CloseRunningApp(null, dir)) return;

        if (File.Exists(PinnedShortcut()))
        {
            ShellVerb(Path.GetDirectoryName(PinnedShortcut()), AppName + ".lnk", "taskbarunpin");
            try { if (File.Exists(PinnedShortcut())) File.Delete(PinnedShortcut()); } catch (Exception) { }
        }
        if (Directory.Exists(StartMenuDir())) Directory.Delete(StartMenuDir(), true);
        if (File.Exists(DesktopShortcut())) File.Delete(DesktopShortcut());
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false);

        string data = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), AppName);
        if (!silent && Directory.Exists(data) && MessageBox.Show(
                "Also delete your Wave7 settings and sign-ins?\n\n" + data, title,
                MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes)
        {
            try { Directory.Delete(data, true); } catch (Exception) { /* in use; leave it */ }
        }

        // Everything but this running program now; a short-lived command prompt removes
        // the folder once it has exited.
        if (File.Exists(Path.Combine(dir, ExeName)))
        {
            foreach (string sub in Directory.GetDirectories(dir)) { try { Directory.Delete(sub, true); } catch (Exception) { } }
            foreach (string f in Directory.GetFiles(dir))
                if (!f.Equals(SelfPath(), StringComparison.OrdinalIgnoreCase)) { try { File.Delete(f); } catch (Exception) { } }
            Process.Start(new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 > nul & rmdir /s /q \"" + dir + "\"")
            {
                CreateNoWindow = true, UseShellExecute = false,
            });
        }
        if (!silent) MessageBox.Show("Wave7 has been removed.", title, MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    // ---- the Setup wizard -------------------------------------------------------------
    // Laid out like a classic NSIS (Modern UI) installer: a white header with the page's
    // title, subtitle and icon, the page below, then an etched line and Back / Next / Cancel.
    // Pages: install folder -> shortcuts -> installing -> finished.

    sealed class InstallForm : Form
    {
        readonly long offset;
        readonly Header head;
        readonly Label headTitle = new Label { AutoSize = true, BackColor = Color.White };
        readonly Label headSub = new Label { AutoSize = true, BackColor = Color.White };
        readonly Panel[] pages = new Panel[4];
        readonly Button back = new Button { Text = "< &Back" };
        readonly Button next = new Button { Text = "&Next >" };
        readonly Button cancel = new Button { Text = "Cancel" };
        readonly TextBox folder = new TextBox();
        readonly Label space = new Label { AutoSize = true };
        readonly CheckBox desktop = new CheckBox { Text = "Create a &desktop shortcut", Checked = true, AutoSize = true };
        readonly CheckBox taskbar = new CheckBox { Text = "&Pin to the taskbar", Checked = true, AutoSize = true };
        readonly CheckBox startMenu = new CheckBox { Text = "Add to the &Start menu (with Wave7 DRM Setup and Uninstall)", Checked = true, AutoSize = true };
        readonly ProgressBar bar = new ProgressBar();
        readonly Label status = new Label { AutoSize = true, Text = "Extracting files..." };
        readonly CheckBox run = new CheckBox { Text = "&Run Wave7", Checked = true, AutoSize = true };
        int page;
        string installDir;

        static readonly string[,] Titles = {
            { "Choose Install Location", "Choose the folder in which to install Wave7." },
            { "Choose Shortcuts", "Choose where Wave7 should appear." },
            { "Installing", "Please wait while Wave7 is being installed." },
            { "Completing Wave7 Setup", "Wave7 has been installed on your computer." },
        };

        public InstallForm(long offset, Header head)
        {
            this.offset = offset;
            this.head = head;
            Text = AppName + " " + head.Version + " Setup";
            Font = new Font("Segoe UI", 9f);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false; MinimizeBox = true;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(497, 360);
            Icon appIcon = null;
            try { appIcon = Icon.ExtractAssociatedIcon(SelfPath()); Icon = appIcon; } catch (Exception) { }

            // Header: white band, title (bold) and subtitle, icon on the right, etched line.
            var header = new Panel { Location = new Point(0, 0), Size = new Size(497, 58), BackColor = Color.White };
            headTitle.Font = new Font("Segoe UI", 9f, FontStyle.Bold);
            headTitle.Location = new Point(12, 10);
            headSub.Location = new Point(24, 30);
            header.Controls.Add(headTitle);
            header.Controls.Add(headSub);
            if (appIcon != null)
                header.Controls.Add(new PictureBox { Image = appIcon.ToBitmap(), SizeMode = PictureBoxSizeMode.CenterImage, Location = new Point(445, 9), Size = new Size(40, 40), BackColor = Color.White });
            Controls.Add(header);
            Controls.Add(new Label { BorderStyle = BorderStyle.Fixed3D, Location = new Point(0, 58), Size = new Size(497, 2) });

            for (int i = 0; i < pages.Length; i++)
            {
                pages[i] = new Panel { Location = new Point(0, 60), Size = new Size(497, 248), Visible = false };
                Controls.Add(pages[i]);
            }

            // 1. Install folder
            var p = pages[0];
            p.Controls.Add(new Label
            {
                Text = "Setup will install Wave7 in the following folder. To install in a different folder, click Browse "
                    + "and select another folder. Click Next to continue.\n\nWave7 installs for your Windows account only, "
                    + "so no administrator rights are needed.",
                Location = new Point(24, 14), Size = new Size(450, 80),
            });
            var group = new GroupBox { Text = "Destination Folder", Location = new Point(24, 104), Size = new Size(450, 58) };
            folder.Text = DefaultInstallDir();
            folder.Location = new Point(14, 24); folder.Size = new Size(330, 23);
            var browse = new Button { Text = "B&rowse...", Location = new Point(354, 22), Size = new Size(82, 26) };
            group.Controls.Add(folder); group.Controls.Add(browse);
            p.Controls.Add(group);
            space.Text = "Space required: " + (head.Size / (1024 * 1024)) + " MB";
            space.Location = new Point(24, 176);
            p.Controls.Add(space);
            browse.Click += delegate
            {
                using (var dlg = new FolderBrowserDialog { Description = "Select the folder to install Wave7 in:", SelectedPath = folder.Text })
                    if (dlg.ShowDialog(this) == DialogResult.OK)
                        folder.Text = dlg.SelectedPath.TrimEnd('\\').EndsWith("\\" + AppName, StringComparison.OrdinalIgnoreCase)
                            ? dlg.SelectedPath : Path.Combine(dlg.SelectedPath, AppName);
            };

            // 2. Shortcuts
            p = pages[1];
            p.Controls.Add(new Label { Text = "Choose where Wave7 should appear, then click Install.", Location = new Point(24, 14), AutoSize = true });
            desktop.Location = new Point(28, 48);
            taskbar.Location = new Point(28, 76);
            startMenu.Location = new Point(28, 104);
            p.Controls.Add(desktop); p.Controls.Add(taskbar); p.Controls.Add(startMenu);
            if (!TaskbarPinSupported())
            {
                taskbar.Checked = false;
                taskbar.Enabled = false;
                p.Controls.Add(new Label
                {
                    Text = "Windows 10 and 11 don't let programs pin themselves. After installing, right-click Wave7 "
                        + "in the Start menu and choose Pin to taskbar.",
                    Location = new Point(46, 132), Size = new Size(420, 40), ForeColor = SystemColors.GrayText,
                });
            }

            // 3. Installing
            p = pages[2];
            status.Location = new Point(24, 20);
            bar.Location = new Point(24, 44); bar.Size = new Size(450, 20);
            p.Controls.Add(status); p.Controls.Add(bar);

            // 4. Finished
            p = pages[3];
            p.Controls.Add(new Label
            {
                Text = "Wave7 has been installed on your computer.\n\nBefore songs can play, run Wave7 DRM Setup once: "
                    + "it's in the Start menu, and in Wave7 under Help. It sets up your own free castLabs signature.\n\n"
                    + "Click Finish to close Setup.",
                Location = new Point(24, 14), Size = new Size(450, 110),
            });
            run.Location = new Point(28, 132);
            p.Controls.Add(run);

            // Bottom: branding over an etched line, then the buttons.
            Controls.Add(new Label { Text = AppName + " " + head.Version, ForeColor = SystemColors.GrayText, Location = new Point(10, 310), AutoSize = true });
            Controls.Add(new Label { BorderStyle = BorderStyle.Fixed3D, Location = new Point(10 + 60, 318), Size = new Size(497 - 80, 2) });
            back.Location = new Point(242, 326); back.Size = new Size(75, 25);
            next.Location = new Point(317, 326); next.Size = new Size(75, 25);
            cancel.Location = new Point(410, 326); cancel.Size = new Size(75, 25);
            Controls.Add(back); Controls.Add(next); Controls.Add(cancel);
            AcceptButton = next;

            back.Click += delegate { if (page > 0) ShowPage(page - 1); };
            next.Click += delegate { Next(); };
            cancel.Click += delegate { Close(); };
            FormClosing += (s, e) =>
            {
                if (page == 2) { e.Cancel = true; return; }   // can't stop halfway
                if (page < 2 && MessageBox.Show(this, "Are you sure you want to quit Wave7 Setup?", Text,
                        MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes) e.Cancel = true;
            };
            ShowPage(0);
        }

        void ShowPage(int n)
        {
            page = n;
            for (int i = 0; i < pages.Length; i++) pages[i].Visible = i == n;
            headTitle.Text = Titles[n, 0];
            headSub.Text = Titles[n, 1];
            back.Enabled = n == 1;
            next.Text = n == 1 ? "&Install" : n == 3 ? "&Finish" : "&Next >";
            next.Enabled = n != 2;
            cancel.Enabled = n < 2;
            next.Focus();
        }

        void Next()
        {
            if (page == 0)
            {
                string dir = folder.Text.Trim();
                if (dir.Length == 0 || !Path.IsPathRooted(dir))
                {
                    MessageBox.Show(this, "Choose a full folder path, for example " + DefaultInstallDir() + ".", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                if (Directory.Exists(dir) && !File.Exists(Path.Combine(dir, ExeName)) && Directory.GetFileSystemEntries(dir).Length > 0)
                {
                    MessageBox.Show(this, "That folder already has other files in it. Choose an empty folder or a new one.",
                        Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                if (!CheckVxKex(this)) return;   // Windows 7/8: Wave7 can't start without VxKex
                ShowPage(1);
            }
            else if (page == 1) StartInstall();
            else if (page == 3)
            {
                if (run.Checked) StartWave7(installDir, "");
                page = 4;   // past the "are you sure" check
                Close();
            }
        }

        void StartInstall()
        {
            string dir = folder.Text.Trim();
            if (!CloseRunningApp(this, dir)) return;
            ShowPage(2);
            bool wantDesktop = desktop.Checked, wantTaskbar = taskbar.Checked && taskbar.Enabled, wantMenu = startMenu.Checked;
            var worker = new Thread(delegate ()
            {
                try
                {
                    Install(offset, head.Version, dir, wantDesktop, wantTaskbar, wantMenu,
                        pct => BeginInvoke((Action)(() => bar.Value = Math.Min(100, Math.Max(0, pct)))));
                    BeginInvoke((Action)(() => { installDir = Path.GetFullPath(dir).TrimEnd('\\'); ShowPage(3); }));
                }
                catch (Exception e)
                {
                    BeginInvoke((Action)(() =>
                    {
                        MessageBox.Show(this, "Setup couldn't finish:\n\n" + e.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
                        ShowPage(1);
                    }));
                }
            });
            worker.SetApartmentState(ApartmentState.STA);   // shortcuts and pinning use COM
            worker.IsBackground = true;
            worker.Start();
        }
    }
}
