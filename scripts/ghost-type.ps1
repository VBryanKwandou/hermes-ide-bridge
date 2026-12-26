param(
  [int]$TargetPid = 0,
  [string]$ProcessName = "",
  [Parameter(Mandatory = $true)]
  [string]$PromptFile,
  [ValidateSet("none", "ctrl+l", "ctrl+alt+i", "ctrl+escape")]
  [string]$Shortcut = "none",
  [ValidateSet("paste", "keystroke")]
  [string]$TypingMode = "paste",
  [int]$AutoSubmit = 1
)

$ErrorActionPreference = "Stop"

function Write-Result {
  param(
    [bool]$Ok,
    [int]$PidValue = 0,
    [string]$WindowTitle = "",
    [string]$Mode = "",
    [int]$CharsSent = 0,
    [string]$ErrorMessage = ""
  )
  $obj = @{
    ok = $Ok
    pid = $PidValue
    windowTitle = $WindowTitle
    mode = $Mode
    charsSent = $CharsSent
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

if ($null -eq $targetProc) {
  Write-Result -Ok $false -Mode $TypingMode -ErrorMessage "No matching active IDE window found."
  exit 2
}

$source = @"
using System;
using System.Runtime.InteropServices;
using System.Threading;

public static class HermesWin32 {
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

    [DllImport("user32.dll", SetLastError = true)]
    public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

    public const int SW_RESTORE = 9;
    public const uint INPUT_KEYBOARD = 1;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    public const ushort VK_CONTROL = 0x11;
    public const ushort VK_MENU = 0x12;
    public const ushort VK_RETURN = 0x0D;
    public const ushort VK_V = 0x56;
    public const ushort VK_L = 0x4C;
    public const ushort VK_I = 0x49;
    public const ushort VK_ESCAPE = 0x1B;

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

    public static bool FocusWindow(IntPtr hWnd) {
        if (hWnd == IntPtr.Zero) return false;
        if (IsIconic(hWnd)) {
            ShowWindow(hWnd, SW_RESTORE);
            Thread.Sleep(140);
        }
        uint curThread = GetCurrentThreadId();
        for (int attempt = 0; attempt < 4; attempt++) {
            IntPtr fg = GetForegroundWindow();
            if (fg == hWnd) return true;
            uint fgPid;
            uint fgThread = GetWindowThreadProcessId(fg, out fgPid);
            bool attached = false;
            if (fgThread != curThread && fgThread != 0) {
                attached = AttachThreadInput(curThread, fgThread, true);
            }
            if (attempt > 0) {
                SendKey(VK_MENU, false);
                Thread.Sleep(15);
                SendKey(VK_MENU, true);
                Thread.Sleep(25);
            }
            BringWindowToTop(hWnd);
            SetForegroundWindow(hWnd);
            if (attached) {
                AttachThreadInput(curThread, fgThread, false);
            }
            Thread.Sleep(140);
            if (GetForegroundWindow() == hWnd) return true;
        }
        return GetForegroundWindow() == hWnd;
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
$dllPath = Join-Path $dllDir "HermesWin32.v3.dll"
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

$hwnd = $targetProc.MainWindowHandle
$focused = [HermesWin32]::FocusWindow($hwnd)
if (-not $focused) {
  Write-Result -Ok $false -PidValue $targetProc.Id -WindowTitle $targetProc.MainWindowTitle -Mode $TypingMode -ErrorMessage "Could not focus target IDE window."
  exit 3
}

if ($Shortcut -eq "ctrl+l") {
  [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_L)
  Start-Sleep -Milliseconds 160
} elseif ($Shortcut -eq "ctrl+alt+i") {
  [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL, [HermesWin32]::VK_MENU), [HermesWin32]::VK_I)
  Start-Sleep -Milliseconds 220
} elseif ($Shortcut -eq "ctrl+escape") {
  [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_ESCAPE)
  Start-Sleep -Milliseconds 240
}

if ($TypingMode -eq "paste") {
  $hadText = $false
  $previousText = ""
  try {
    if ([System.Windows.Forms.Clipboard]::ContainsText()) {
      $hadText = $true
      $previousText = [System.Windows.Forms.Clipboard]::GetText()
    }
  } catch {}

  try {
    [System.Windows.Forms.Clipboard]::SetText($promptText)
    Start-Sleep -Milliseconds 90
    [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_V)
    Start-Sleep -Milliseconds 160
    if ($AutoSubmit -ne 0) {
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $false)
      Start-Sleep -Milliseconds 25
      [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $true)
    }
    Start-Sleep -Milliseconds 220
  } finally {
    try {
      if ($hadText) {
        [System.Windows.Forms.Clipboard]::SetText($previousText)
      } else {
        [System.Windows.Forms.Clipboard]::Clear()
      }
    } catch {}
  }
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

Write-Result -Ok $true -PidValue $targetProc.Id -WindowTitle $targetProc.MainWindowTitle -Mode $TypingMode -CharsSent $promptText.Length
