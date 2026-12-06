using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace AlexandrusPonte
{
    /*
     * Controles virtuais pelo driver ViGEmBus (o mesmo usado pelo DS4Windows,
     * Sunshine e outros). Falamos com o driver direto por DeviceIoControl, sem
     * ViGEmClient.dll: nada a baixar além do próprio driver.
     *
     * Protocolo portado de ViGEm/ViGEmClient (MIT, Nefarius Software Solutions):
     * include/ViGEm/km/BusShared.h e include/ViGEm/Common.h.
     *
     * Para o Windows (e para o jogo) o controle é um Xbox 360 com fio (XInput)
     * ou um DualShock 4 com fio (HID), igual a um controle de verdade ligado na USB.
     */
    public class VirtualPads : IDisposable
    {
        static readonly Guid BusGuid = new Guid("96E42B22-F5E9-42F8-B043-ED0F932F014F");
        const uint IOCTL_VIGEM_PLUGIN_TARGET = 0x002AA004;
        const uint IOCTL_VIGEM_UNPLUG_TARGET = 0x002AA008;
        const uint IOCTL_VIGEM_CHECK_VERSION = 0x002AA00C;
        const uint IOCTL_VIGEM_WAIT_DEVICE_READY = 0x002AA010;
        const uint IOCTL_XUSB_SUBMIT_REPORT = 0x002AA808;
        const uint IOCTL_DS4_SUBMIT_REPORT = 0x002AA80C;
        const int TargetsMax = 16;

        SafeFileHandle bus;
        readonly object lk = new object();
        readonly HashSet<int> serials = new HashSet<int>();
        public string Error { get; private set; }
        /** Último motivo de falha ao ligar um controle (para o log da Ponte). */
        public string LastPlugError;
        public bool Available { get { return bus != null && !bus.IsInvalid; } }

        /** Abre o driver. Sem driver, Available = false e Error diz por quê. */
        public VirtualPads()
        {
            try { Open(); }
            catch (Exception ex) { Error = ex.Message; Close(); }
        }

        void Open()
        {
            Guid g = BusGuid;
            IntPtr set = SetupDiGetClassDevs(ref g, IntPtr.Zero, IntPtr.Zero, DIGCF_PRESENT | DIGCF_DEVICEINTERFACE);
            if (set == new IntPtr(-1)) throw new Exception("SetupDi falhou (" + Marshal.GetLastWin32Error() + ")");
            try
            {
                SP_DEVICE_INTERFACE_DATA d = new SP_DEVICE_INTERFACE_DATA();
                d.cbSize = Marshal.SizeOf(typeof(SP_DEVICE_INTERFACE_DATA));
                for (int idx = 0; SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, idx, ref d); idx++)
                {
                    int need;
                    SetupDiGetDeviceInterfaceDetail(set, ref d, IntPtr.Zero, 0, out need, IntPtr.Zero);
                    if (need <= 0) continue;
                    IntPtr buf = Marshal.AllocHGlobal(need);
                    try
                    {
                        // SP_DEVICE_INTERFACE_DETAIL_DATA_W: cbSize = 8 em x64 (DWORD + WCHAR[1] alinhado)
                        Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
                        if (!SetupDiGetDeviceInterfaceDetail(set, ref d, buf, need, out need, IntPtr.Zero)) continue;
                        string path = Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4));
                        SafeFileHandle h = CreateFile(path, GENERIC_READ | GENERIC_WRITE, 3, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
                        if (h.IsInvalid) continue;
                        byte[] ver = new byte[8];
                        PutU32(ver, 0, 8); PutU32(ver, 4, 1);
                        if (Ioctl(h, IOCTL_VIGEM_CHECK_VERSION, ver)) { bus = h; return; }
                        h.Dispose();
                    }
                    finally { Marshal.FreeHGlobal(buf); }
                }
            }
            finally { SetupDiDestroyDeviceInfoList(set); }
            throw new Exception("Driver ViGEmBus não encontrado. Instale o ViGEmBus para usar controles.");
        }

        /** Liga um controle. Devolve o número de série (1..16) ou 0 se não deu. */
        public int Plug(bool ds4)
        {
            lock (lk)
            {
                if (!Available) return 0;
                for (int serial = 1; serial <= TargetsMax; serial++)
                {
                    if (serials.Contains(serial)) continue;
                    byte[] p = new byte[16];
                    PutU32(p, 0, 16); PutU32(p, 4, (uint)serial); PutU32(p, 8, ds4 ? 2u : 0u);
                    PutU16(p, 12, ds4 ? (ushort)0x054C : (ushort)0x045E);
                    PutU16(p, 14, ds4 ? (ushort)0x05C4 : (ushort)0x028E);
                    if (!Ioctl(bus, IOCTL_VIGEM_PLUGIN_TARGET, p)) { LastPlugError = "plugin " + serial + ": " + Marshal.GetLastWin32Error(); continue; } // série ocupada (outro app): próxima
                    byte[] w = new byte[8];
                    PutU32(w, 0, 8); PutU32(w, 4, (uint)serial);
                    bool ready = Ioctl(bus, IOCTL_VIGEM_WAIT_DEVICE_READY, w) || Marshal.GetLastWin32Error() == 87; // 87: driver antigo
                    if (!ready) { LastPlugError = "wait " + serial + ": " + Marshal.GetLastWin32Error(); UnplugRaw(serial); return 0; }
                    serials.Add(serial);
                    return serial;
                }
                return 0;
            }
        }

        public void Unplug(int serial)
        {
            lock (lk)
            {
                if (!serials.Remove(serial)) return;
                UnplugRaw(serial);
            }
        }

        void UnplugRaw(int serial)
        {
            byte[] u = new byte[8];
            PutU32(u, 0, 8); PutU32(u, 4, (uint)serial);
            Ioctl(bus, IOCTL_VIGEM_UNPLUG_TARGET, u);
        }

        /** Estado no formato XInput (botões XUSB, gatilhos 0..255, analógicos com Y para cima). */
        public bool Submit(int serial, bool ds4, ushort buttons, byte lt, byte rt, short lx, short ly, short rx, short ry)
        {
            lock (lk)
            {
                if (!serials.Contains(serial)) return false;
                if (!ds4)
                {
                    byte[] r = new byte[20];
                    PutU32(r, 0, 20); PutU32(r, 4, (uint)serial);
                    PutU16(r, 8, buttons); r[10] = lt; r[11] = rt;
                    PutU16(r, 12, (ushort)lx); PutU16(r, 14, (ushort)ly); PutU16(r, 16, (ushort)rx); PutU16(r, 18, (ushort)ry);
                    return Ioctl(bus, IOCTL_XUSB_SUBMIT_REPORT, r);
                }
                // DS4_SUBMIT_REPORT: Size, SerialNo, DS4_REPORT (9 bytes + 1 de alinhamento), total 20
                byte[] d = new byte[20];
                PutU32(d, 0, 20); PutU32(d, 4, (uint)serial);
                d[8] = AxisToByte(lx, false); d[9] = AxisToByte(ly, true);
                d[10] = AxisToByte(rx, false); d[11] = AxisToByte(ry, true);
                PutU16(d, 12, Ds4Buttons(buttons, lt, rt));
                d[14] = (byte)((buttons & 0x0400) != 0 ? 1 : 0); // PS
                d[15] = lt; d[16] = rt;
                return Ioctl(bus, IOCTL_DS4_SUBMIT_REPORT, d);
            }
        }

        /** DS4: 0x80 é o centro e Y cresce para baixo. */
        static byte AxisToByte(short v, bool invert)
        {
            int x = (v + 32768) >> 8;
            if (invert) x = 255 - x;
            return (byte)Math.Max(0, Math.Min(255, x));
        }

        static ushort Ds4Buttons(ushort b, byte lt, byte rt)
        {
            int o = 0;
            if ((b & 0x1000) != 0) o |= 1 << 5;  // A → cruz
            if ((b & 0x2000) != 0) o |= 1 << 6;  // B → círculo
            if ((b & 0x4000) != 0) o |= 1 << 4;  // X → quadrado
            if ((b & 0x8000) != 0) o |= 1 << 7;  // Y → triângulo
            if ((b & 0x0100) != 0) o |= 1 << 8;  // LB → L1
            if ((b & 0x0200) != 0) o |= 1 << 9;  // RB → R1
            if (lt > 30) o |= 1 << 10;           // L2 digital
            if (rt > 30) o |= 1 << 11;           // R2 digital
            if ((b & 0x0020) != 0) o |= 1 << 12; // Back → Share
            if ((b & 0x0010) != 0) o |= 1 << 13; // Start → Options
            if ((b & 0x0040) != 0) o |= 1 << 14; // L3
            if ((b & 0x0080) != 0) o |= 1 << 15; // R3
            bool up = (b & 1) != 0, down = (b & 2) != 0, left = (b & 4) != 0, right = (b & 8) != 0;
            int dpad = 8;
            if (up && right) dpad = 1; else if (down && right) dpad = 3; else if (down && left) dpad = 5; else if (up && left) dpad = 7;
            else if (up) dpad = 0; else if (right) dpad = 2; else if (down) dpad = 4; else if (left) dpad = 6;
            return (ushort)(o | dpad);
        }

        public void Dispose()
        {
            lock (lk)
            {
                if (Available) foreach (int s in new List<int>(serials)) UnplugRaw(s);
                serials.Clear();
                Close();
            }
        }

        void Close()
        {
            if (bus != null) { bus.Dispose(); bus = null; }
        }

        static void PutU32(byte[] b, int o, uint v) { b[o] = (byte)v; b[o + 1] = (byte)(v >> 8); b[o + 2] = (byte)(v >> 16); b[o + 3] = (byte)(v >> 24); }
        static void PutU16(byte[] b, int o, ushort v) { b[o] = (byte)v; b[o + 1] = (byte)(v >> 8); }

        static bool Ioctl(SafeFileHandle h, uint code, byte[] input)
        {
            int ret;
            return DeviceIoControl(h, code, input, input.Length, IntPtr.Zero, 0, out ret, IntPtr.Zero);
        }

        const int DIGCF_PRESENT = 2, DIGCF_DEVICEINTERFACE = 0x10;
        const uint GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000;

        [StructLayout(LayoutKind.Sequential)]
        struct SP_DEVICE_INTERFACE_DATA { public int cbSize; public Guid InterfaceClassGuid; public int Flags; public IntPtr Reserved; }

        [DllImport("setupapi.dll", SetLastError = true)]
        static extern IntPtr SetupDiGetClassDevs(ref Guid g, IntPtr enumerator, IntPtr parent, int flags);
        [DllImport("setupapi.dll", SetLastError = true)]
        static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr devInfo, ref Guid g, int index, ref SP_DEVICE_INTERFACE_DATA d);
        [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool SetupDiGetDeviceInterfaceDetail(IntPtr set, ref SP_DEVICE_INTERFACE_DATA d, IntPtr detail, int size, out int required, IntPtr devInfo);
        [DllImport("setupapi.dll")]
        static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern SafeFileHandle CreateFile(string name, uint access, int share, IntPtr sec, int disposition, int flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DeviceIoControl(SafeFileHandle h, uint code, byte[] inBuf, int inSize, IntPtr outBuf, int outSize, out int returned, IntPtr overlapped);
    }
}
