using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace AlexandrusPonte
{
    /*
     * Remote Play: injeta no Windows os comandos que a página de quem compartilha
     * recebeu dos espectadores.
     *
     * - Teclado: SendInput com SCANCODE (jogos leem a posição física da tecla,
     *   inclusive por DirectInput/Raw Input).
     * - Mouse: absoluto (mapeado na janela alvo ou no monitor) ou relativo (para
     *   jogos com câmera no mouse; gera Raw Input como um mouse de verdade).
     * - Controle: Xbox 360 ou DualShock 4 virtual pelo ViGEmBus (VirtualPads).
     *
     * Proteções:
     * - Nada passa sem 'arm' (o anfitrião ligou o Remote Play e escolheu o alvo).
     * - Alvo "janela": teclado e mouse só valem com uma janela DAQUELE processo em
     *   primeiro plano; caso contrário os comandos são descartados (soltar tecla
     *   sempre passa, para nada ficar preso).
     * - Teclas Windows nunca passam; Alt+Tab, Alt+F4, Alt+Esc, Ctrl+Esc e
     *   Ctrl+Shift+Esc são descartados.
     * - Atalho global Ctrl+Shift+F11 no PC do anfitrião corta tudo na hora.
     * - Desconectou (página fechada, outro cliente): solta tudo e desliga os controles.
     */
    public class InputSession
    {
        public static readonly InputSession Shared = new InputSession();
        public const string Hotkey = "Ctrl+Shift+F11";

        readonly object lk = new object();
        VirtualPads pads;
        InputClient owner;
        bool armed;
        bool targetWindow;
        IntPtr hwnd;
        int targetPid;
        int monX, monY, monW, monH;
        bool padDs4;
        // tecla (sc | ext<<8) → espectadores segurando
        readonly Dictionary<int, HashSet<int>> keysDown = new Dictionary<int, HashSet<int>>();
        readonly Dictionary<int, HashSet<int>> buttonsDown = new Dictionary<int, HashSet<int>>();
        readonly Dictionary<long, Pad> padMap = new Dictionary<long, Pad>();
        long lastBackgroundNote;
        public bool HotkeyOk { get; private set; }

        class Pad { public int U, I, Serial; public bool Ds4; public long Last; public bool Neutral; }

        InputSession()
        {
            Thread t = new Thread(HotkeyLoop); t.IsBackground = true; t.Start();
            Thread s = new Thread(StaleLoop); s.IsBackground = true; s.Start();
        }

        public VirtualPads Pads
        {
            get
            {
                lock (lk)
                {
                    if (pads == null || !pads.Available) { if (pads != null) pads.Dispose(); pads = new VirtualPads(); }
                    return pads;
                }
            }
        }

        public bool Armed { get { lock (lk) { return armed; } } }

        public void Attach(InputClient c)
        {
            InputClient old;
            lock (lk) { old = owner; owner = c; }
            if (old != null && old != c) { Disarm(old, "replaced"); old.Close(); }
        }

        public void Detach(InputClient c)
        {
            lock (lk) { if (owner != c) return; }
            Disarm(c, null);
            lock (lk) { if (owner == c) owner = null; }
        }

        bool IsOwner(InputClient c) { lock (lk) { return owner == c; } }

        /* ---------------- alvo ---------------- */

        public string Arm(InputClient c, Dictionary<string, object> target, bool ds4)
        {
            if (!IsOwner(c)) throw new PonteException("not-owner", "Outra página está controlando a Ponte.");
            string kind = target != null && target.ContainsKey("kind") ? target["kind"] as string : null;
            string title;
            lock (lk)
            {
                ReleaseAllLocked();
                if (kind == "window")
                {
                    long h = Convert.ToInt64(target["hwnd"]);
                    IntPtr w = new IntPtr(h);
                    if (!Win.IsWindow(w)) throw new PonteException("bad-target", "Essa janela não existe mais.");
                    uint pid; Win.GetWindowThreadProcessId(w, out pid);
                    targetWindow = true; hwnd = w; targetPid = (int)pid;
                    title = Win.Title(w);
                }
                else if (kind == "monitor")
                {
                    int idx = Convert.ToInt32(target["index"]);
                    List<Win.MonitorInfo> ms = Win.Monitors();
                    if (idx < 0 || idx >= ms.Count) throw new PonteException("bad-target", "Esse monitor não existe.");
                    Win.MonitorInfo m = ms[idx];
                    targetWindow = false; hwnd = IntPtr.Zero; targetPid = 0;
                    monX = m.X; monY = m.Y; monW = m.W; monH = m.H;
                    title = "Monitor " + (idx + 1) + (m.Primary ? " (principal)" : "");
                }
                else throw new PonteException("bad-request", "Alvo inválido.");
                padDs4 = ds4;
                armed = true;
            }
            Console.WriteLine("Remote Play ligado: " + title);
            return title;
        }

        /** reason null = desconexão silenciosa. */
        public void Disarm(InputClient c, string reason)
        {
            bool was;
            lock (lk)
            {
                if (c != null && owner != c) return;
                was = armed;
                armed = false;
                ReleaseAllLocked();
            }
            if (was) Console.WriteLine("Remote Play desligado" + (reason != null ? " (" + reason + ")" : ""));
            if (reason != null && c != null) c.Disarmed(reason);
            if (c != null) c.SendPads(new List<object>());
        }

        void ReleaseAllLocked()
        {
            foreach (int k in new List<int>(keysDown.Keys)) SendKey(k & 0xFF, (k >> 8) != 0, false);
            keysDown.Clear();
            foreach (int b in new List<int>(buttonsDown.Keys)) SendButton(b, false);
            buttonsDown.Clear();
            if (pads != null) foreach (Pad p in padMap.Values) pads.Unplug(p.Serial);
            padMap.Clear();
        }

        /** Alvo janela: uma janela do mesmo processo está em primeiro plano? */
        bool ForegroundOk()
        {
            if (!targetWindow) return true;
            IntPtr fg = Win.GetForegroundWindow();
            if (fg == IntPtr.Zero) return false;
            uint pid; Win.GetWindowThreadProcessId(fg, out pid);
            return (int)pid == targetPid;
        }

        void NoteBackground(InputClient c)
        {
            long now = Environment.TickCount;
            if (now - lastBackgroundNote < 2000 && lastBackgroundNote != 0) return;
            lastBackgroundNote = now;
            c.SendSimple("background");
        }

        bool CheckTarget(InputClient c)
        {
            if (targetWindow && !Win.IsWindow(hwnd))
            {
                armed = false;
                ReleaseAllLocked();
                ThreadPool.QueueUserWorkItem(delegate { c.Disarmed("target-closed"); c.SendPads(new List<object>()); });
                Console.WriteLine("Remote Play desligado (a janela alvo fechou)");
                return false;
            }
            return true;
        }

        /* ---------------- comandos ---------------- */

        static readonly HashSet<int> BlockedKeys = new HashSet<int> { 0x15B, 0x15C }; // Windows esq/dir

        public void Key(InputClient c, int u, int sc, bool ext, bool down)
        {
            if (sc <= 0 || sc > 0x7F) return;
            int k = sc | (ext ? 0x100 : 0);
            if (BlockedKeys.Contains(k)) return;
            lock (lk)
            {
                if (!armed || owner != c || !CheckTarget(c)) return;
                HashSet<int> who;
                keysDown.TryGetValue(k, out who);
                if (!down)
                {
                    // soltar sempre passa (mesmo fora de foco), senão a tecla ficaria presa
                    if (who == null || !who.Remove(u)) return;
                    if (who.Count > 0) return; // outra pessoa ainda segura
                    keysDown.Remove(k);
                    SendKey(sc, ext, false);
                    return;
                }
                if (!ForegroundOk()) { NoteBackground(c); return; }
                if (ComboBlocked(sc)) return;
                if (who == null) { who = new HashSet<int>(); keysDown[k] = who; }
                who.Add(u);
                SendKey(sc, ext, true); // repetir "down" é o autorrepetir normal do teclado
            }
        }

        bool Held(int sc) { return keysDown.ContainsKey(sc) || keysDown.ContainsKey(sc | 0x100); }

        bool ComboBlocked(int sc)
        {
            bool alt = Held(0x38), ctrl = Held(0x1D), shift = Held(0x2A) || Held(0x36);
            if (alt && (sc == 0x0F || sc == 0x3E || sc == 0x01)) return true; // Alt+Tab, Alt+F4, Alt+Esc
            if (ctrl && sc == 0x01) return true;                               // Ctrl+Esc, Ctrl+Shift+Esc
            if (ctrl && shift && sc == 0x57) return true;                      // o atalho de pânico
            return false;
        }

        public void Button(InputClient c, int u, int b, bool down)
        {
            if (b < 0 || b > 4) return;
            lock (lk)
            {
                if (!armed || owner != c || !CheckTarget(c)) return;
                HashSet<int> who;
                buttonsDown.TryGetValue(b, out who);
                if (!down)
                {
                    if (who == null || !who.Remove(u)) return;
                    if (who.Count > 0) return;
                    buttonsDown.Remove(b);
                    SendButton(b, false);
                    return;
                }
                if (!ForegroundOk()) { NoteBackground(c); return; }
                if (who == null) { who = new HashSet<int>(); buttonsDown[b] = who; }
                if (who.Contains(u)) return;
                who.Add(u);
                if (who.Count == 1) SendButton(b, true);
            }
        }

        /** x, y em 0..1 dentro do alvo. */
        public void MoveAbs(InputClient c, double x, double y)
        {
            if (double.IsNaN(x) || double.IsNaN(y)) return;
            x = Math.Max(0, Math.Min(1, x)); y = Math.Max(0, Math.Min(1, y));
            lock (lk)
            {
                if (!armed || owner != c || !CheckTarget(c)) return;
                if (!ForegroundOk()) { NoteBackground(c); return; }
                int rx, ry, rw, rh;
                if (targetWindow)
                {
                    Win.RECT r;
                    if (!Win.VisibleRect(hwnd, out r)) return;
                    rx = r.Left; ry = r.Top; rw = r.Right - r.Left; rh = r.Bottom - r.Top;
                }
                else { rx = monX; ry = monY; rw = monW; rh = monH; }
                if (rw <= 0 || rh <= 0) return;
                int px = rx + (int)Math.Round(x * (rw - 1));
                int py = ry + (int)Math.Round(y * (rh - 1));
                int vx = Win.GetSystemMetrics(76), vy = Win.GetSystemMetrics(77), vw = Win.GetSystemMetrics(78), vh = Win.GetSystemMetrics(79);
                if (vw <= 1 || vh <= 1) return;
                int nx = (int)Math.Round((px - vx) * 65535.0 / (vw - 1));
                int ny = (int)Math.Round((py - vy) * 65535.0 / (vh - 1));
                Win.SendMouse(nx, ny, 0, Win.MOUSEEVENTF_MOVE | Win.MOUSEEVENTF_ABSOLUTE | Win.MOUSEEVENTF_VIRTUALDESK);
            }
        }

        public void MoveRel(InputClient c, int dx, int dy)
        {
            dx = Math.Max(-2000, Math.Min(2000, dx)); dy = Math.Max(-2000, Math.Min(2000, dy));
            if (dx == 0 && dy == 0) return;
            lock (lk)
            {
                if (!armed || owner != c || !CheckTarget(c)) return;
                if (!ForegroundOk()) { NoteBackground(c); return; }
                Win.SendMouse(dx, dy, 0, Win.MOUSEEVENTF_MOVE);
            }
        }

        public void Wheel(InputClient c, int dx, int dy)
        {
            dx = Math.Max(-1200, Math.Min(1200, dx)); dy = Math.Max(-1200, Math.Min(1200, dy));
            lock (lk)
            {
                if (!armed || owner != c || !CheckTarget(c)) return;
                if (!ForegroundOk()) { NoteBackground(c); return; }
                // na web, deltaY positivo = rolar para baixo; no Windows, positivo = para cima
                if (dy != 0) Win.SendMouse(0, 0, unchecked((uint)(-dy)), Win.MOUSEEVENTF_WHEEL);
                if (dx != 0) Win.SendMouse(0, 0, unchecked((uint)dx), Win.MOUSEEVENTF_HWHEEL);
            }
        }

        public void PadState(InputClient c, int u, int i, ushort b, byte lt, byte rt, short lx, short ly, short rx, short ry)
        {
            if (i < 0 || i > 1) return;
            bool changed = false;
            lock (lk)
            {
                if (!armed || owner != c) return;
                long key = ((long)u << 8) | (uint)i;
                Pad p;
                if (!padMap.TryGetValue(key, out p))
                {
                    if (padMap.Count >= 4) return;
                    VirtualPads vp = PadsLocked();
                    if (!vp.Available) return;
                    int serial = vp.Plug(padDs4);
                    if (serial == 0) { Console.WriteLine("Não consegui ligar o controle virtual: " + vp.LastPlugError); return; }
                    p = new Pad { U = u, I = i, Serial = serial, Ds4 = padDs4 };
                    padMap[key] = p;
                    changed = true;
                    Console.WriteLine("Controle virtual " + (padDs4 ? "DualShock 4" : "Xbox 360") + " ligado (espectador " + u + ", controle " + (i + 1) + ")");
                }
                p.Last = Environment.TickCount;
                p.Neutral = false;
                pads.Submit(p.Serial, p.Ds4, (ushort)(b & 0xF7FF), lt, rt, lx, ly, rx, ry);
            }
            if (changed) c.SendPads(PadList());
        }

        VirtualPads PadsLocked()
        {
            if (pads == null || !pads.Available) { if (pads != null) pads.Dispose(); pads = new VirtualPads(); }
            return pads;
        }

        public void PadGone(InputClient c, int u, int i)
        {
            bool changed = false;
            lock (lk)
            {
                if (owner != c) return;
                long key = ((long)u << 8) | (uint)i;
                Pad p;
                if (padMap.TryGetValue(key, out p)) { pads.Unplug(p.Serial); padMap.Remove(key); changed = true; }
            }
            if (changed) c.SendPads(PadList());
        }

        /** O espectador u saiu ou perdeu o foco: solta o que ele segurava. */
        public void ReleaseUser(InputClient c, int u)
        {
            bool changed = false;
            lock (lk)
            {
                if (owner != c) return;
                foreach (KeyValuePair<int, HashSet<int>> kv in new List<KeyValuePair<int, HashSet<int>>>(keysDown))
                {
                    if (!kv.Value.Remove(u) || kv.Value.Count > 0) continue;
                    keysDown.Remove(kv.Key);
                    SendKey(kv.Key & 0xFF, (kv.Key >> 8) != 0, false);
                }
                foreach (KeyValuePair<int, HashSet<int>> kv in new List<KeyValuePair<int, HashSet<int>>>(buttonsDown))
                {
                    if (!kv.Value.Remove(u) || kv.Value.Count > 0) continue;
                    buttonsDown.Remove(kv.Key);
                    SendButton(kv.Key, false);
                }
                foreach (KeyValuePair<long, Pad> kv in new List<KeyValuePair<long, Pad>>(padMap))
                {
                    if (kv.Value.U != u) continue;
                    pads.Unplug(kv.Value.Serial);
                    padMap.Remove(kv.Key);
                    changed = true;
                }
            }
            if (changed) c.SendPads(PadList());
        }

        public List<object> PadList()
        {
            List<object> items = new List<object>();
            lock (lk)
            {
                foreach (Pad p in padMap.Values)
                {
                    Dictionary<string, object> d = new Dictionary<string, object>();
                    d["u"] = p.U; d["i"] = p.I; d["type"] = p.Ds4 ? "ds4" : "xbox";
                    items.Add(d);
                }
            }
            return items;
        }

        /** Controle sem notícia há 1 s (conexão caiu no meio): volta ao repouso. */
        void StaleLoop()
        {
            while (true)
            {
                Thread.Sleep(250);
                lock (lk)
                {
                    long now = Environment.TickCount;
                    foreach (Pad p in padMap.Values)
                    {
                        if (p.Neutral || now - p.Last < 1000) continue;
                        p.Neutral = true;
                        pads.Submit(p.Serial, p.Ds4, 0, 0, 0, 0, 0, 0, 0);
                    }
                }
            }
        }

        void HotkeyLoop()
        {
            // MOD_CONTROL | MOD_SHIFT | MOD_NOREPEAT, VK_F11
            HotkeyOk = Win.RegisterHotKey(IntPtr.Zero, 0xA1E, 0x0002 | 0x0004 | 0x4000, 0x7A);
            if (!HotkeyOk) { Console.WriteLine("Aviso: o atalho " + Hotkey + " já está em uso por outro programa."); return; }
            Win.MSG msg;
            while (Win.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                if (msg.message != 0x0312) continue;
                InputClient c;
                lock (lk) { c = owner; }
                if (Armed) { Console.WriteLine("Atalho " + Hotkey + ": comandos remotos cortados."); Disarm(c, "hotkey"); }
            }
        }

        static void SendKey(int sc, bool ext, bool down)
        {
            uint f = Win.KEYEVENTF_SCANCODE | (ext ? Win.KEYEVENTF_EXTENDEDKEY : 0) | (down ? 0 : Win.KEYEVENTF_KEYUP);
            Win.SendKeyboard((ushort)sc, f);
        }

        static void SendButton(int b, bool down)
        {
            uint f; uint data = 0;
            switch (b)
            {
                case 0: f = down ? 0x0002u : 0x0004u; break;
                case 1: f = down ? 0x0020u : 0x0040u; break;
                case 2: f = down ? 0x0008u : 0x0010u; break;
                case 3: f = down ? 0x0080u : 0x0100u; data = 1; break;
                default: f = down ? 0x0080u : 0x0100u; data = 2; break;
            }
            Win.SendMouse(0, 0, data, f);
        }
    }

    /** Uma página conectada em ws://127.0.0.1:47613/input. */
    public class InputClient
    {
        readonly WsConnection ws;
        public readonly string Origin;
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

        public InputClient(WsConnection w, string origin) { ws = w; Origin = origin; }

        void Send(Dictionary<string, object> d) { try { ws.SendText(Server.ToJson(d)); } catch (Exception) { } }
        static Dictionary<string, object> Msg(string t) { Dictionary<string, object> d = new Dictionary<string, object>(); d["t"] = t; return d; }
        public void SendSimple(string t) { Send(Msg(t)); }
        public void Disarmed(string reason) { Dictionary<string, object> d = Msg("disarmed"); d["reason"] = reason; Send(d); }
        public void SendPads(List<object> items) { Dictionary<string, object> d = Msg("pads"); d["items"] = items; Send(d); }
        public void Close() { ws.Close(); }

        public void Run()
        {
            InputSession.Shared.Attach(this);
            try
            {
                while (true)
                {
                    string text;
                    try { text = ws.ReadText(); } catch (Exception) { return; }
                    if (text == null) return;
                    try { Handle(text); }
                    catch (PonteException pe) { Dictionary<string, object> d = Msg("error"); d["code"] = pe.Code; d["message"] = pe.Message; Send(d); }
                    catch (Exception ex) { Dictionary<string, object> d = Msg("error"); d["code"] = "bad-request"; d["message"] = "Requisição inválida: " + ex.Message; Send(d); }
                }
            }
            finally { InputSession.Shared.Detach(this); ws.Close(); }
        }

        static int I(Dictionary<string, object> m, string k)
        {
            object v; if (!m.TryGetValue(k, out v) || v == null) throw new PonteException("bad-request", "Campo '" + k + "' ausente.");
            if (v is int) return (int)v;
            if (v is decimal) return (int)Math.Round((decimal)v);
            if (v is long) return (int)(long)v;
            if (v is double) return (int)Math.Round((double)v);
            throw new PonteException("bad-request", "Campo '" + k + "' inválido.");
        }

        static double D(Dictionary<string, object> m, string k)
        {
            object v; if (!m.TryGetValue(k, out v) || v == null) throw new PonteException("bad-request", "Campo '" + k + "' ausente.");
            return Convert.ToDouble(v, System.Globalization.CultureInfo.InvariantCulture);
        }

        static short S16(int v) { return (short)Math.Max(-32768, Math.Min(32767, v)); }
        static byte U8(int v) { return (byte)Math.Max(0, Math.Min(255, v)); }

        void Handle(string text)
        {
            Dictionary<string, object> m = Json.Deserialize<Dictionary<string, object>>(text);
            object to; if (m == null || !m.TryGetValue("t", out to) || !(to is string)) throw new PonteException("bad-request", "Mensagem sem campo 't'.");
            InputSession s = InputSession.Shared;
            switch ((string)to)
            {
                case "k": s.Key(this, I(m, "u"), I(m, "sc"), I(m, "e") == 1, I(m, "d") == 1); break;
                case "mb": s.Button(this, I(m, "u"), I(m, "b"), I(m, "d") == 1); break;
                case "ma": s.MoveAbs(this, D(m, "x"), D(m, "y")); break;
                case "mr": s.MoveRel(this, I(m, "x"), I(m, "y")); break;
                case "mw": s.Wheel(this, I(m, "x"), I(m, "y")); break;
                case "gp":
                    s.PadState(this, I(m, "u"), I(m, "i"), (ushort)(I(m, "b") & 0xFFFF), U8(I(m, "lt")), U8(I(m, "rt")),
                        S16(I(m, "lx")), S16(I(m, "ly")), S16(I(m, "rx")), S16(I(m, "ry")));
                    break;
                case "gpx": s.PadGone(this, I(m, "u"), I(m, "i")); break;
                case "rel": s.ReleaseUser(this, I(m, "u")); break;
                case "hello":
                    {
                        VirtualPads vp = s.Pads;
                        Dictionary<string, object> d = Msg("hello");
                        d["app"] = "alexandrus-ponte"; d["version"] = Server.Version; d["input"] = true;
                        d["gamepad"] = vp.Available;
                        if (!vp.Available) d["gamepadError"] = vp.Error;
                        d["hotkey"] = s.HotkeyOk ? InputSession.Hotkey : null;
                        Send(d);
                        break;
                    }
                case "targets":
                    {
                        Dictionary<string, object> d = Msg("targets");
                        List<object> ws2 = new List<object>();
                        foreach (Win.WindowInfo w in Win.Windows())
                        {
                            Dictionary<string, object> o = new Dictionary<string, object>();
                            o["hwnd"] = w.Hwnd.ToInt64(); o["title"] = w.Title; o["process"] = w.Process; o["pid"] = w.Pid;
                            o["x"] = w.X; o["y"] = w.Y; o["w"] = w.W; o["h"] = w.H;
                            ws2.Add(o);
                        }
                        List<object> ms = new List<object>();
                        List<Win.MonitorInfo> mons = Win.Monitors();
                        for (int i = 0; i < mons.Count; i++)
                        {
                            Dictionary<string, object> o = new Dictionary<string, object>();
                            o["index"] = i; o["name"] = mons[i].Name; o["primary"] = mons[i].Primary;
                            o["x"] = mons[i].X; o["y"] = mons[i].Y; o["w"] = mons[i].W; o["h"] = mons[i].H;
                            ms.Add(o);
                        }
                        d["windows"] = ws2; d["monitors"] = ms;
                        Send(d);
                        break;
                    }
                case "arm":
                    {
                        object tg; m.TryGetValue("target", out tg);
                        object pt; m.TryGetValue("padType", out pt);
                        string title = s.Arm(this, tg as Dictionary<string, object>, (pt as string) == "ds4");
                        Dictionary<string, object> d = Msg("armed"); d["target"] = tg; d["title"] = title;
                        Send(d);
                        break;
                    }
                case "disarm": s.Disarm(this, "requested"); break;
                case "ping": SendSimple("pong"); break;
                default: throw new PonteException("bad-request", "Tipo de mensagem desconhecido: " + to);
            }
        }
    }

    /** Win32 para o Remote Play. */
    public static class Win
    {
        public const uint KEYEVENTF_EXTENDEDKEY = 1, KEYEVENTF_KEYUP = 2, KEYEVENTF_SCANCODE = 8;
        public const uint MOUSEEVENTF_MOVE = 1, MOUSEEVENTF_WHEEL = 0x0800, MOUSEEVENTF_HWHEEL = 0x1000, MOUSEEVENTF_VIRTUALDESK = 0x4000, MOUSEEVENTF_ABSOLUTE = 0x8000;
        /** Marca nos eventos injetados ("ALXP"), para depuração. */
        static readonly IntPtr Mark = new IntPtr(0x414C5850);

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT { public int Left, Top, Right, Bottom; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int ptX, ptY; }

        [StructLayout(LayoutKind.Explicit)]
        struct INPUT
        {
            [FieldOffset(0)] public uint type;
            [FieldOffset(8)] public MOUSEINPUT mi;
            [FieldOffset(8)] public KEYBDINPUT ki;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

        [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
        [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
        [DllImport("user32.dll")] public static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
        [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll")] static extern long GetWindowLongPtr(IntPtr h, int idx);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
        delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
        delegate bool MonitorEnumProc(IntPtr mon, IntPtr hdc, ref RECT r, IntPtr l);
        [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc cb, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr mon, ref MONITORINFOEX mi);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
        [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct MONITORINFOEX { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }

        /** Coordenadas em pixels físicos, iguais às da captura do navegador. */
        public static void InitDpi()
        {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
        }

        public static void SendKeyboard(ushort sc, uint flags)
        {
            INPUT[] i = new INPUT[1];
            i[0].type = 1;
            i[0].ki.wScan = sc; i[0].ki.dwFlags = flags; i[0].ki.dwExtraInfo = Mark;
            SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
        }

        public static void SendMouse(int dx, int dy, uint data, uint flags)
        {
            INPUT[] i = new INPUT[1];
            i[0].type = 0;
            i[0].mi.dx = dx; i[0].mi.dy = dy; i[0].mi.mouseData = data; i[0].mi.dwFlags = flags; i[0].mi.dwExtraInfo = Mark;
            SendInput(1, i, Marshal.SizeOf(typeof(INPUT)));
        }

        public static string Title(IntPtr h)
        {
            int n = GetWindowTextLength(h);
            if (n <= 0) return "";
            StringBuilder sb = new StringBuilder(n + 1);
            GetWindowText(h, sb, sb.Capacity);
            return sb.ToString();
        }

        /** Retângulo visível (sem a borda invisível de redimensionar): o mesmo que a captura de janela mostra. */
        public static bool VisibleRect(IntPtr h, out RECT r)
        {
            if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0 && r.Right > r.Left) return true;
            return GetWindowRect(h, out r);
        }

        public class WindowInfo { public IntPtr Hwnd; public string Title, Process; public int Pid, X, Y, W, H; }
        public class MonitorInfo { public string Name; public bool Primary; public int X, Y, W, H; }

        /** Janelas que aparecem na barra de tarefas (as mesmas que o seletor do navegador lista). */
        public static List<WindowInfo> Windows()
        {
            List<WindowInfo> list = new List<WindowInfo>();
            int self = Process.GetCurrentProcess().Id;
            EnumWindows(delegate (IntPtr h, IntPtr l)
            {
                if (!IsWindowVisible(h) || IsIconic(h) || GetWindow(h, 4) != IntPtr.Zero) return true; // 4 = GW_OWNER
                long ex = GetWindowLongPtr(h, -20);
                if ((ex & 0x80) != 0) return true; // WS_EX_TOOLWINDOW
                int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
                string title = Title(h);
                if (title.Length == 0) return true;
                RECT r; if (!VisibleRect(h, out r) || r.Right - r.Left < 50 || r.Bottom - r.Top < 50) return true;
                uint pid; GetWindowThreadProcessId(h, out pid);
                if ((int)pid == self) return true;
                string pname = "";
                try { pname = Process.GetProcessById((int)pid).ProcessName + ".exe"; } catch (Exception) { }
                list.Add(new WindowInfo { Hwnd = h, Title = title, Process = pname, Pid = (int)pid, X = r.Left, Y = r.Top, W = r.Right - r.Left, H = r.Bottom - r.Top });
                return true;
            }, IntPtr.Zero);
            return list;
        }

        public static List<MonitorInfo> Monitors()
        {
            List<MonitorInfo> list = new List<MonitorInfo>();
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr mon, IntPtr hdc, ref RECT rc, IntPtr l)
            {
                MONITORINFOEX mi = new MONITORINFOEX();
                mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
                if (!GetMonitorInfo(mon, ref mi)) return true;
                list.Add(new MonitorInfo
                {
                    Name = mi.szDevice ?? "",
                    Primary = (mi.dwFlags & 1) != 0,
                    X = mi.rcMonitor.Left, Y = mi.rcMonitor.Top,
                    W = mi.rcMonitor.Right - mi.rcMonitor.Left, H = mi.rcMonitor.Bottom - mi.rcMonitor.Top,
                });
                return true;
            }, IntPtr.Zero);
            return list;
        }
    }
}
