# Janela de teste do Remote Play: registra teclas, cliques, rolagem e movimento
# do mouse num arquivo (uma linha por evento). Usada por input-smoke.mjs e pelo e2e.
#   powershell -STA -File janela-teste.ps1 <arquivo-de-log> [titulo]
param([string]$Log, [string]$Titulo = 'Alexandrus Teste Remote Play')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Dpi {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte sc, uint flags, UIntPtr extra);
  // O Windows só deixa trazer para a frente quem recebeu a última tecla: um Alt "solto" destrava.
  public static bool Front(IntPtr h) {
    if (GetForegroundWindow() == h) return true;
    keybd_event(0x12, 0, 0, UIntPtr.Zero); keybd_event(0x12, 0, 2, UIntPtr.Zero);
    return SetForegroundWindow(h);
  }
}
'@
[Dpi]::SetProcessDPIAware() | Out-Null
$w = New-Object System.IO.StreamWriter($Log, $false, (New-Object System.Text.UTF8Encoding($false)))
$w.AutoFlush = $true
function L([string]$s) { $w.WriteLine($s) }

$f = New-Object System.Windows.Forms.Form
$f.Text = $Titulo
$f.StartPosition = 'Manual'
$f.Location = New-Object System.Drawing.Point(80, 80)
$f.ClientSize = New-Object System.Drawing.Size(800, 450)
$f.BackColor = [System.Drawing.Color]::FromArgb(0, 70, 140)
$f.KeyPreview = $true
$f.TopMost = $true
$lbl = New-Object System.Windows.Forms.Label
$lbl.Text = 'Remote Play: teste'; $lbl.ForeColor = 'White'; $lbl.AutoSize = $true
$lbl.Font = New-Object System.Drawing.Font('Segoe UI', 28); $lbl.Location = New-Object System.Drawing.Point(40, 40)
$lbl.Enabled = $false
$f.Controls.Add($lbl)

$f.add_PreviewKeyDown({ param($s, $e) $e.IsInputKey = $true })
$f.add_KeyDown({ param($s, $e)
  L ("kd " + $e.KeyCode)
  # tecla L: acende/apaga a janela (o teste de atraso cronometra a mudança chegando no vídeo)
  if ($e.KeyCode -eq 'L') {
    if ($f.BackColor.R -gt 128) { $f.BackColor = [System.Drawing.Color]::FromArgb(0, 70, 140) } else { $f.BackColor = [System.Drawing.Color]::White }
    $f.Refresh()
  }
  $e.Handled = $true; $e.SuppressKeyPress = $true
})
$f.add_KeyUp({ param($s, $e) L ("ku " + $e.KeyCode); $e.Handled = $true })
$f.add_MouseDown({ param($s, $e) L ("md " + $e.Button + " " + $e.X + " " + $e.Y) })
$f.add_MouseUp({ param($s, $e) L ("mu " + $e.Button + " " + $e.X + " " + $e.Y) })
$f.add_MouseWheel({ param($s, $e) L ("mw " + $e.Delta) })
$last = 0
$f.add_MouseMove({ param($s, $e)
  $now = [Environment]::TickCount
  if ($now - $script:last -gt 30) { $script:last = $now; L ("mm " + $e.X + " " + $e.Y) }
})
$f.add_Shown({ L ("ready " + $f.Handle + " " + $f.ClientSize.Width + " " + $f.ClientSize.Height); $f.Activate() })
$f.add_Activated({ L 'activated' })
$f.add_Deactivate({
  $fg = [Dpi]::GetForegroundWindow()
  $p = 0; [void][Dpi]::GetWindowThreadProcessId($fg, [ref]$p)
  $name = ''; try { $name = (Get-Process -Id $p).ProcessName } catch {}
  L ("deactivate " + $name)
})
$f.add_FormClosed({ L 'closed'; $w.Close() })
# Para o teste trazer a janela para a frente de novo: arquivo <log>.front
$t = New-Object System.Windows.Forms.Timer
$t.Interval = 100
$t.add_Tick({ if (Test-Path ($Log + '.front')) { Remove-Item ($Log + '.front'); $f.TopMost = $true; $ok = [Dpi]::Front($f.Handle); $f.Activate(); L ("front " + $ok) } })
$t.Start()
[System.Windows.Forms.Application]::Run($f)
