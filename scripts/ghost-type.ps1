param(
  [int]$TargetPid = 0,
  [long]$TargetHwnd = 0,
  [string]$ProcessName = "",
  [Parameter(Mandatory = $true)]
  [string]$PromptFile,
  [ValidateSet("none", "ctrl+l", "ctrl+alt+i", "ctrl+escape", "alt+y", "ctrl+alt+shift+y", "vscode-claude-palette")]
  [string]$Shortcut = "none",
  [ValidateSet("paste", "keystroke")]
  [string]$TypingMode = "paste",
  [int]$AutoSubmit = 1,
  [string]$PostFocusUrl = "",
  [string]$PostFocusBody = ""
)

$ErrorActionPreference = "Stop"

function Write-Result {
  param(
    [bool]$Ok,
    [int]$PidValue = 0,
    [long]$HwndValue = 0,
    [string]$WindowTitle = "",
    [string]$Mode = "",
    [int]$CharsSent = 0,
    [bool]$RelayFocused = $false,
    [string]$ErrorMessage = ""
  )
  $obj = @{
    ok = $Ok
    pid = $PidValue
    hwnd = $HwndValue
    windowTitle = $WindowTitle
    mode = $Mode
    charsSent = $CharsSent
    relayFocused = $RelayFocused
    error = $ErrorMessage
  }
  Write-Output ($obj | ConvertTo-Json -Compress)
}

if (-not (Test-Path -LiteralPath $PromptFile)) {
  Write-Result -Ok $false -Mode $TypingMode -ErrorMessage "Prompt file not found."
  exit 1
}

$promptText = [System.IO.File]::ReadAllText($PromptFile, [System.Text.Encoding]::UTF8)
if ([string]::IsNullOrEmpty($promptText)) {
  Write-Result -Ok $false -Mode $TypingMode -ErrorMessage "Prompt text is empty."
  exit 1
}

$source = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class HermesWin32 {
    [DllImport("user32.dll")]
    public static extern bool IsWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int maxCount);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool BringWindowToTop(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("kernel32.dll")]
    public static extern uint GetCurrentThreadId();

    [DllImport("user32.dll")]
    public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);

    [DllImport("user32.dll")]
    public static extern bool AllowSetForegroundWindow(int dwProcessId);

    [DllImport("user32.dll")]
    public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    public const int SW_SHOW = 5;
    public const int SW_RESTORE = 9;
    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public const ushort VK_CONTROL = 0x11;
    public const ushort VK_SHIFT = 0x10;
    public const ushort VK_MENU = 0x12;
    public const ushort VK_RETURN = 0x0D;
    public const ushort VK_V = 0x56;
    public const ushort VK_L = 0x4C;
    public const ushort VK_I = 0x49;
    public const ushort VK_P = 0x50;
    public const ushort VK_Y = 0x59;
    public const ushort VK_ESCAPE = 0x1B;
    public const byte VK_F15 = 0x7E;

    [StructLayout(LayoutKind.Sequential)]
    public struct INPUT {
        public uint type;
        public InputUnion U;
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct InputUnion {
        [FieldOffset(0)]
        public KEYBDINPUT ki;
        [FieldOffset(0)]
        public MOUSEINPUT mi;
        [FieldOffset(0)]
        public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct KEYBDINPUT {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MOUSEINPUT {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    public static string GetWindowTitleText(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return "";
        StringBuilder sb = new StringBuilder(512);
        GetWindowText(hWnd, sb, 512);
        return sb.ToString();
    }

    public static uint GetWindowPid(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return 0;
        uint pid;
        GetWindowThreadProcessId(hWnd, out pid);
        return pid;
    }

    public static uint GetForegroundPid() {
        IntPtr fg = GetForegroundWindow();
        if (fg == IntPtr.Zero) return 0;
        uint fgPid;
        GetWindowThreadProcessId(fg, out fgPid);
        return fgPid;
    }

    public static bool IsFocused(IntPtr hWnd, uint targetPid, bool strictHwnd) {
        IntPtr fg = GetForegroundWindow();
        if (fg == hWnd) return true;
        if (strictHwnd) return false;
        if (fg == IntPtr.Zero || targetPid == 0) return false;
        uint fgPid;
        GetWindowThreadProcessId(fg, out fgPid);
        return fgPid == targetPid;
    }

    public static bool TryAttachFocus(IntPtr hWnd) {
        AllowSetForegroundWindow(-1);
        uint curThread = GetCurrentThreadId();
        uint tPid;
        uint targetThread = GetWindowThreadProcessId(hWnd, out tPid);
        IntPtr fg = GetForegroundWindow();
        uint fgPid;
        uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
        bool a1 = fgThread != 0 && fgThread != curThread && AttachThreadInput(curThread, fgThread, true);
        bool a2 = targetThread != 0 && targetThread != curThread && AttachThreadInput(curThread, targetThread, true);
        try {
            BringWindowToTop(hWnd);
            return SetForegroundWindow(hWnd);
        } finally {
            if (a2) AttachThreadInput(curThread, targetThread, false);
            if (a1) AttachThreadInput(curThread, fgThread, false);
        }
    }

    public static bool FocusWindow(IntPtr hWnd, uint targetPid, bool strictHwnd) {
        if (hWnd == IntPtr.Zero || !IsWindow(hWnd)) return false;
        if (IsIconic(hWnd)) {
            ShowWindow(hWnd, SW_RESTORE);
            Thread.Sleep(140);
        }
        if (!IsWindowVisible(hWnd)) {
            ShowWindow(hWnd, SW_SHOW);
            Thread.Sleep(100);
        }
        if (IsFocused(hWnd, targetPid, strictHwnd)) return true;

        TryAttachFocus(hWnd);
        Thread.Sleep(150);
        if (IsFocused(hWnd, targetPid, strictHwnd)) return true;

        keybd_event(VK_F15, 0, 0, UIntPtr.Zero);
        Thread.Sleep(15);
        keybd_event(VK_F15, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
        Thread.Sleep(15);

        TryAttachFocus(hWnd);
        Thread.Sleep(150);
        return IsFocused(hWnd, targetPid, strictHwnd);
    }

    public static void SendKey(ushort vk, bool keyUp) {
        INPUT inp = new INPUT();
        inp.type = INPUT_KEYBOARD;
        inp.U.ki.wVk = vk;
        inp.U.ki.dwFlags = keyUp ? KEYEVENTF_KEYUP : 0;
        SendInput(1, new INPUT[] { inp }, Marshal.SizeOf(typeof(INPUT)));
    }

    public static void SendChord(ushort[] modifiers, ushort key) {
        foreach (ushort m in modifiers) { SendKey(m, false); Thread.Sleep(15); }
        SendKey(key, false);
        Thread.Sleep(25);
        SendKey(key, true);
        for (int i = modifiers.Length - 1; i >= 0; i--) {
            Thread.Sleep(15);
            SendKey(modifiers[i], true);
        }
    }

    public static void SendUnicodeChar(char ch) {
        INPUT[] inputs = new INPUT[2];
        inputs[0].type = INPUT_KEYBOARD;
        inputs[0].U.ki.wScan = ch;
        inputs[0].U.ki.dwFlags = KEYEVENTF_UNICODE;

        inputs[1].type = INPUT_KEYBOARD;
        inputs[1].U.ki.wScan = ch;
        inputs[1].U.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;

        SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
    }
}
"@

$dllDir = Join-Path $env:LOCALAPPDATA "hermes-bridge"
$dllPath = Join-Path $dllDir "HermesWin32.v8.dll"
$loaded = $false
if (Test-Path -LiteralPath $dllPath) {
  try {
    Add-Type -Path $dllPath -ErrorAction Stop | Out-Null
    $loaded = $true
  } catch {}
}
if (-not $loaded) {
  try {
    New-Item -ItemType Directory -Force -Path $dllDir | Out-Null
    Add-Type -TypeDefinition $source -Language CSharp -OutputAssembly $dllPath -ErrorAction Stop | Out-Null
    Add-Type -Path $dllPath -ErrorAction Stop | Out-Null
    $loaded = $true
  } catch {}
}
if (-not $loaded) {
  Add-Type -TypeDefinition $source -Language CSharp -ErrorAction SilentlyContinue | Out-Null
}
Add-Type -AssemblyName System.Windows.Forms | Out-Null

$hwnd = [IntPtr]::Zero
$strictHwnd = $false
$resolvedPid = 0
$winTitle = ""

if ($TargetHwnd -gt 0 -and [HermesWin32]::IsWindow([IntPtr]$TargetHwnd)) {
  $hwnd = [IntPtr]$TargetHwnd
  $strictHwnd = $true
  $resolvedPid = [int][HermesWin32]::GetWindowPid($hwnd)
  if ($resolvedPid -eq 0) { $resolvedPid = $TargetPid }
  $winTitle = [HermesWin32]::GetWindowTitleText($hwnd)
} else {
  $targetProc = $null
  if ($TargetPid -gt 0) {
    try {
      $candidate = Get-Process -Id $TargetPid -ErrorAction Stop
      if ($candidate.MainWindowHandle -ne [IntPtr]::Zero) {
        $targetProc = $candidate
      }
    } catch {}
  }
  if ($null -eq $targetProc -and -not [string]::IsNullOrWhiteSpace($ProcessName)) {
    $matches = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
    if ($matches) {
      $targetProc = $matches | Select-Object -First 1
    }
  }
  if ($null -ne $targetProc) {
    $hwnd = $targetProc.MainWindowHandle
    $resolvedPid = $targetProc.Id
    $winTitle = $targetProc.MainWindowTitle
  }
}

if ($hwnd -eq [IntPtr]::Zero) {
  Write-Result -Ok $false -Mode $TypingMode -ErrorMessage "No matching active IDE window found."
  exit 2
}

$focused = [HermesWin32]::FocusWindow($hwnd, [uint32]$resolvedPid, $strictHwnd)
if (-not $focused -and -not $strictHwnd) {
  try {
    $wsh = New-Object -ComObject WScript.Shell
    [void]$wsh.AppActivate($resolvedPid)
    Start-Sleep -Milliseconds 160
    $focused = [HermesWin32]::FocusWindow($hwnd, [uint32]$resolvedPid, $strictHwnd)
  } catch {}
}
if (-not $focused) {
  $fgPid = [HermesWin32]::GetForegroundPid()
  Write-Result -Ok $false -PidValue $resolvedPid -HwndValue $hwnd.ToInt64() -WindowTitle $winTitle -Mode $TypingMode -ErrorMessage "Could not focus target IDE window (PID $resolvedPid HWND $($hwnd.ToInt64())); foreground held by PID $fgPid."
  exit 3
}

$relayFocused = $false
if (-not [string]::IsNullOrWhiteSpace($PostFocusUrl)) {
  try {
    $bodyToSend = if ([string]::IsNullOrWhiteSpace($PostFocusBody)) { "{}" } else { $PostFocusBody }
    $resp = Invoke-RestMethod -Uri $PostFocusUrl -Method Post -ContentType "application/json" -Body $bodyToSend -TimeoutSec 2 -ErrorAction Stop
    if ($resp -and $resp.ok) {
      $relayFocused = $true
      Start-Sleep -Milliseconds 420
    }
  } catch {}
}

$needsClipboard = ($TypingMode -eq "paste") -or ((-not $relayFocused) -and ($Shortcut -eq "vscode-claude-palette"))
$hadText = $false
$previousText = ""
if ($needsClipboard) {
  try {
    if ([System.Windows.Forms.Clipboard]::ContainsText()) {
      $hadText = $true
      $previousText = [System.Windows.Forms.Clipboard]::GetText()
    }
  } catch {}
}

try {
  if (-not $relayFocused) {
    if ($Shortcut -eq "ctrl+l") {
      [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_L)
      Start-Sleep -Milliseconds 180
    } elseif ($Shortcut -eq "ctrl+alt+i") {
      [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL, [HermesWin32]::VK_MENU), [HermesWin32]::VK_I)
      Start-Sleep -Milliseconds 240
    } elseif ($Shortcut -eq "ctrl+escape") {
      [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_ESCAPE)
      Start-Sleep -Milliseconds 240
    } elseif ($Shortcut -eq "alt+y") {
      [HermesWin32]::SendChord(@([HermesWin32]::VK_MENU), [HermesWin32]::VK_Y)
      Start-Sleep -Milliseconds 420
    } elseif ($Shortcut -eq "ctrl+alt+shift+y") {
      [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL, [HermesWin32]::VK_MENU, [HermesWin32]::VK_SHIFT), [HermesWin32]::VK_Y)
      Start-Sleep -Milliseconds 380
    } elseif ($Shortcut -eq "vscode-claude-palette") {
      [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL, [HermesWin32]::VK_SHIFT), [HermesWin32]::VK_P)
      Start-Sleep -Milliseconds 300
      [System.Windows.Forms.Clipboard]::SetText("Claude Code: Focus Input")
      Start-Sleep -Milliseconds 80
      [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_V)
      Start-Sleep -Milliseconds 260
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $false)
      Start-Sleep -Milliseconds 25
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $true)
      Start-Sleep -Milliseconds 550
    }
  }

  if ($TypingMode -eq "paste") {
    [System.Windows.Forms.Clipboard]::SetText($promptText)
    Start-Sleep -Milliseconds 90
    [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_V)
    Start-Sleep -Milliseconds 240
    if ($AutoSubmit -ne 0) {
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $false)
      Start-Sleep -Milliseconds 25
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $true)
    }
    Start-Sleep -Milliseconds 280
  } else {
    $normalized = $promptText -replace "`r`n", "`n"
    foreach ($ch in $normalized.ToCharArray()) {
      if ($ch -eq "`n") {
        [HermesWin32]::SendKey(0x10, $false)
        [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $false)
        [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $true)
        [HermesWin32]::SendKey(0x10, $true)
      } else {
        [HermesWin32]::SendUnicodeChar($ch)
      }
      Start-Sleep -Milliseconds 6
    }
    if ($AutoSubmit -ne 0) {
      Start-Sleep -Milliseconds 100
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $false)
      Start-Sleep -Milliseconds 25
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $true)
    }
  }
} finally {
  if ($needsClipboard) {
    try {
      if ($hadText) {
        [System.Windows.Forms.Clipboard]::SetText($previousText)
      } else {
        [System.Windows.Forms.Clipboard]::Clear()
      }
    } catch {}
  }
}

if (-not [HermesWin32]::IsWindowVisible($hwnd)) {
  [void][HermesWin32]::ShowWindow($hwnd, [HermesWin32]::SW_SHOW)
}

Write-Result -Ok $true -PidValue $resolvedPid -HwndValue $hwnd.ToInt64() -WindowTitle $winTitle -Mode $TypingMode -CharsSent $promptText.Length -RelayFocused $relayFocused
