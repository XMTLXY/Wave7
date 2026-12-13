// Rebrands the Electron exe as Wave7 at build time: replaces its icon and its version
// details (the name Explorer, Task Manager and Properties show). build.ps1 runs it right
// after renaming electron.exe, before any castLabs signing (a VMP signature must be made
// after the exe's last change).
//
//   exeres.exe <target.exe> <icon.ico> <version a.b.c> Key=Value ...
//   e.g. exeres.exe Wave7.exe Wave7.ico 1.0.0 ProductName=Wave7 CompanyName=XMTLXY
//
// Only uses Windows' own resource-update API (the same one rcedit uses), so no downloads.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

static class ExeRes
{
    const uint LOAD_LIBRARY_AS_DATAFILE = 0x2;
    static readonly IntPtr RT_ICON = (IntPtr)3, RT_GROUP_ICON = (IntPtr)14, RT_VERSION = (IntPtr)16;

    delegate bool EnumNameProc(IntPtr h, IntPtr type, IntPtr name, IntPtr param);
    delegate bool EnumLangProc(IntPtr h, IntPtr type, IntPtr name, ushort lang, IntPtr param);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr LoadLibraryEx(string file, IntPtr h, uint flags);
    [DllImport("kernel32")] static extern bool FreeLibrary(IntPtr h);
    [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool EnumResourceNames(IntPtr h, IntPtr type, EnumNameProc cb, IntPtr param);
    [DllImport("kernel32", CharSet = CharSet.Unicode)] static extern bool EnumResourceLanguages(IntPtr h, IntPtr type, IntPtr name, EnumLangProc cb, IntPtr param);
    [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);
    [DllImport("kernel32", SetLastError = true)] static extern bool UpdateResource(IntPtr h, IntPtr type, IntPtr name, ushort lang, byte[] data, uint size);
    [DllImport("kernel32", SetLastError = true)] static extern bool EndUpdateResource(IntPtr h, bool discard);

    // Existing (type, integer id, language) entries, so the old icons and version can be removed.
    static List<KeyValuePair<int, ushort>> Existing(IntPtr mod, IntPtr type)
    {
        var found = new List<KeyValuePair<int, ushort>>();
        EnumResourceNames(mod, type, (h, t, name, p) =>
        {
            if (((long)name >> 16) != 0) return true;   // only numbered resources (Electron's are)
            int id = (int)(long)name;
            EnumResourceLanguages(h, t, name, (h2, t2, n2, lang, p2) => { found.Add(new KeyValuePair<int, ushort>(id, lang)); return true; }, IntPtr.Zero);
            return true;
        }, IntPtr.Zero);
        return found;
    }

    static void Check(bool ok, string what) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), what); }

    static int Main(string[] args)
    {
        if (args.Length < 3) { Console.Error.WriteLine("usage: exeres <target.exe> <icon.ico> <version> Key=Value ..."); return 2; }
        try
        {
            string target = args[0];
            byte[] ico = File.ReadAllBytes(args[1]);
            string version = args[2];
            var strings = new List<KeyValuePair<string, string>>();
            for (int i = 3; i < args.Length; i++)
            {
                int eq = args[i].IndexOf('=');
                strings.Add(new KeyValuePair<string, string>(args[i].Substring(0, eq), args[i].Substring(eq + 1)));
            }

            IntPtr mod = LoadLibraryEx(target, IntPtr.Zero, LOAD_LIBRARY_AS_DATAFILE);
            Check(mod != IntPtr.Zero, "Loading " + target);
            var oldIcons = Existing(mod, RT_ICON);
            var oldGroups = Existing(mod, RT_GROUP_ICON);
            var oldVersions = Existing(mod, RT_VERSION);
            FreeLibrary(mod);
            ushort lang = oldGroups.Count > 0 ? oldGroups[0].Value : (ushort)1033;

            IntPtr upd = BeginUpdateResource(target, false);
            Check(upd != IntPtr.Zero, "Opening " + target + " for update");
            foreach (var r in oldIcons) Check(UpdateResource(upd, RT_ICON, (IntPtr)r.Key, r.Value, null, 0), "Removing icon " + r.Key);
            foreach (var r in oldGroups) Check(UpdateResource(upd, RT_GROUP_ICON, (IntPtr)r.Key, r.Value, null, 0), "Removing icon group " + r.Key);
            foreach (var r in oldVersions) Check(UpdateResource(upd, RT_VERSION, (IntPtr)r.Key, r.Value, null, 0), "Removing version " + r.Key);

            // .ico -> one RT_ICON per image (ids 1..n) + RT_GROUP_ICON #1 (entries with the id instead of the file offset).
            int count = BitConverter.ToUInt16(ico, 4);
            var group = new MemoryStream();
            var gw = new BinaryWriter(group);
            gw.Write((ushort)0); gw.Write((ushort)1); gw.Write((ushort)count);
            for (int i = 0; i < count; i++)
            {
                int e = 6 + i * 16;
                int size = BitConverter.ToInt32(ico, e + 8), offset = BitConverter.ToInt32(ico, e + 12);
                byte[] img = new byte[size];
                Buffer.BlockCopy(ico, offset, img, 0, size);
                Check(UpdateResource(upd, RT_ICON, (IntPtr)(i + 1), lang, img, (uint)img.Length), "Writing icon " + (i + 1));
                gw.Write(ico, e, 12);
                gw.Write((ushort)(i + 1));
            }
            byte[] grp = group.ToArray();
            Check(UpdateResource(upd, RT_GROUP_ICON, (IntPtr)1, lang, grp, (uint)grp.Length), "Writing icon group");

            byte[] ver = VersionInfo(version, strings);
            Check(UpdateResource(upd, RT_VERSION, (IntPtr)1, lang, ver, (uint)ver.Length), "Writing version info");
            Check(EndUpdateResource(upd, false), "Saving " + target);
            Console.WriteLine("Rebranded " + Path.GetFileName(target) + ": " + count + " icon sizes, version " + version);
            return 0;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("exeres: " + e.Message);
            return 1;
        }
    }

    // ---- VS_VERSIONINFO ---------------------------------------------------------------
    // Each block: WORD length, WORD valueLength, WORD type (1 = text), key (UTF-16, NUL),
    // pad to 4, value, pad to 4, children (each starting on a 4-byte boundary).
    static byte[] Block(string key, byte[] value, int valueLength, bool text, params byte[][] children)
    {
        var ms = new MemoryStream();
        var w = new BinaryWriter(ms);
        w.Write((ushort)0); w.Write((ushort)valueLength); w.Write((ushort)(text ? 1 : 0));
        w.Write(Encoding.Unicode.GetBytes(key + "\0"));
        Pad(w);
        if (value != null) { w.Write(value); }
        foreach (byte[] c in children) { Pad(w); w.Write(c); }
        byte[] b = ms.ToArray();
        BitConverter.GetBytes((ushort)b.Length).CopyTo(b, 0);
        return b;
    }

    static void Pad(BinaryWriter w) { while (w.BaseStream.Length % 4 != 0) w.Write((byte)0); }

    static byte[] VersionInfo(string version, List<KeyValuePair<string, string>> strings)
    {
        string[] p = (version + ".0.0.0").Split('.');
        uint ms = (uint.Parse(p[0]) << 16) | uint.Parse(p[1]), ls = (uint.Parse(p[2]) << 16) | uint.Parse(p[3]);
        var fixedInfo = new MemoryStream();
        var f = new BinaryWriter(fixedInfo);
        f.Write(0xFEEF04BDu); f.Write(0x00010000u);
        f.Write(ms); f.Write(ls); f.Write(ms); f.Write(ls);  // file version, product version
        f.Write(0x3Fu); f.Write(0u);                       // flags mask, flags
        f.Write(0x40004u); f.Write(1u); f.Write(0u);       // VOS_NT_WINDOWS32, VFT_APP, subtype
        f.Write(0u); f.Write(0u);                          // date

        var entries = new List<byte[]>();
        foreach (var s in strings)
        {
            string v = s.Value + "\0";
            entries.Add(Block(s.Key, Encoding.Unicode.GetBytes(v), v.Length, true));
        }
        byte[] table = Block("040904B0", null, 0, true, entries.ToArray());   // US English, Unicode
        byte[] stringInfo = Block("StringFileInfo", null, 0, true, table);
        byte[] translation = Block("Translation", BitConverter.GetBytes(0x04B00409u), 4, false);
        byte[] varInfo = Block("VarFileInfo", null, 0, true, translation);
        return Block("VS_VERSION_INFO", fixedInfo.ToArray(), 52, false, stringInfo, varInfo);
    }
}
