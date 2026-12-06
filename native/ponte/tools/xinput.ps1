# Lê os 4 slots do XInput e imprime JSON: o que um jogo veria agora.
#   powershell -File xinput.ps1
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class XI {
  [StructLayout(LayoutKind.Sequential)] public struct GAMEPAD { public ushort wButtons; public byte bLeftTrigger, bRightTrigger; public short sThumbLX, sThumbLY, sThumbRX, sThumbRY; }
  [StructLayout(LayoutKind.Sequential)] public struct STATE { public uint dwPacketNumber; public GAMEPAD Gamepad; }
  [DllImport("xinput1_4.dll")] public static extern uint XInputGetState(uint i, out STATE s);
}
'@
$out = @()
for ($i = 0; $i -lt 4; $i++) {
  $s = New-Object XI+STATE
  $r = [XI]::XInputGetState($i, [ref]$s)
  if ($r -eq 0) {
    $g = $s.Gamepad
    $out += [pscustomobject]@{ slot = $i; buttons = $g.wButtons; lt = $g.bLeftTrigger; rt = $g.bRightTrigger; lx = $g.sThumbLX; ly = $g.sThumbLY; rx = $g.sThumbRX; ry = $g.sThumbRY }
  }
}
ConvertTo-Json -InputObject @($out) -Compress
