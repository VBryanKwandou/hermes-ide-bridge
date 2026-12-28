param(
  [int]$TargetPid = 0,
  [long]$TargetHwnd = 0,
  [string]$ProcessName = "",
  [ValidateSet("auto", "claude-desktop", "claude-vscode", "vscode-copilot", "generic")]
  [string]$TargetKind = "auto",
  [string]$SessionTitle = "",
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
    [string]$UiaTarget = "",
    [string]$SubmittedVia = "",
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
    uiaTarget = $UiaTarget
    submittedVia = $SubmittedVia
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

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    public static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    public static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out POINT lpPoint);

    [DllImport("user32.dll")]
    public static extern bool SetCursorPos(int X, int Y);

    public const int SW_SHOW = 5;
    public const int SW_RESTORE = 9;
    public const uint INPUT_MOUSE = 0;
    public const uint INPUT_KEYBOARD = 1;
    public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    public const uint MOUSEEVENTF_LEFTUP = 0x0004;
    public const uint KEYEVENTF_KEYUP = 0x0002;
    public const uint KEYEVENTF_UNICODE = 0x0004;

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT {
        public int X;
        public int Y;
    }

    public static void EnablePerMonitorDpi() {
        try {
            if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
                SetProcessDPIAware();
            }
        } catch {
            try { SetProcessDPIAware(); } catch {}
        }
    }

    public static bool ClickPhysicalPoint(IntPtr expectedHwnd, int x, int y) {
        if (expectedHwnd == IntPtr.Zero) return false;
        if (GetForegroundWindow() != expectedHwnd) return false;
        int vx = GetSystemMetrics(76);
        int vy = GetSystemMetrics(77);
        int vw = GetSystemMetrics(78);
        int vh = GetSystemMetrics(79);
        if (vw <= 0 || vh <= 0) return false;
        if (x < vx || x >= (vx + vw) || y < vy || y >= (vy + vh)) return false;

        POINT oldPos;
        bool hasOld = GetCursorPos(out oldPos);
        if (!SetCursorPos(x, y)) return false;
        Thread.Sleep(25);

        INPUT down = new INPUT();
        down.type = INPUT_MOUSE;
        down.U.mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
        INPUT up = new INPUT();
        up.type = INPUT_MOUSE;
        up.U.mi.dwFlags = MOUSEEVENTF_LEFTUP;

        SendInput(1, new INPUT[] { down }, Marshal.SizeOf(typeof(INPUT)));
        Thread.Sleep(20);
        SendInput(1, new INPUT[] { up }, Marshal.SizeOf(typeof(INPUT)));
        Thread.Sleep(45);

        if (hasOld) {
            SetCursorPos(oldPos.X, oldPos.Y);
        }
        return true;
    }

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
$dllPath = Join-Path $dllDir "HermesWin32.v9.dll"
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
[HermesWin32]::EnablePerMonitorDpi()
Add-Type -AssemblyName System.Windows.Forms | Out-Null

$uiaReady = $false
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes -ErrorAction Stop | Out-Null
  $uiaReady = $true
} catch {
  $uiaReady = $false
}

function Get-UiaRoot([IntPtr]$WindowHandle) {
  if (-not $uiaReady -or $WindowHandle -eq [IntPtr]::Zero) { return $null }
  try {
    return [System.Windows.Automation.AutomationElement]::FromHandle($WindowHandle)
  } catch {
    return $null
  }
}

function Invoke-UiaButton($Button) {
  if ($null -eq $Button) { return $false }
  try {
    if (-not $Button.Current.IsEnabled) { return $false }
    $pat = $null
    if ($Button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pat)) {
      $pat.Invoke()
      return $true
    }
  } catch {}
  return $false
}

function Click-UiaElementCenter($El, [IntPtr]$WinHwnd, $UiaRoot) {
  if ($null -eq $El -or $WinHwnd -eq [IntPtr]::Zero) { return $false }
  try {
    $r = $El.Current.BoundingRectangle
    if ([double]::IsInfinity($r.X) -or [double]::IsInfinity($r.Y) -or [double]::IsNaN($r.Width) -or [double]::IsNaN($r.Height)) {
      return $false
    }
    if ($r.Width -lt 10 -or $r.Height -lt 10) { return $false }
    $cx = [int][Math]::Round($r.X + ($r.Width / 2.0))
    $cy = [int][Math]::Round($r.Y + ($r.Height / 2.0))
    if ($null -ne $UiaRoot) {
      try {
        $wr = $UiaRoot.Current.BoundingRectangle
        if (-not [double]::IsInfinity($wr.X) -and -not [double]::IsInfinity($wr.Y) -and $wr.Width -gt 0 -and $wr.Height -gt 0) {
          if ($cx -lt $wr.X -or $cx -gt ($wr.X + $wr.Width) -or $cy -lt $wr.Y -or $cy -gt ($wr.Y + $wr.Height)) {
            return $false
          }
        }
      } catch {}
    }
    return [HermesWin32]::ClickPhysicalPoint($WinHwnd, $cx, $cy)
  } catch {
    return $false
  }
}

function Normalize-MatchText([string]$Text) {
  if ([string]::IsNullOrWhiteSpace($Text)) { return "" }
  $ellipsis = [char]0x2026
  $s = $Text.ToLowerInvariant().Replace($ellipsis, " ").Replace("...", " ")
  $s = $s -replace ',\s*editor group\s+\d+\s*$', ''
  $s = $s -replace '[^a-z0-9\s]+', ' '
  $s = ($s -replace '\s+', ' ').Trim()
  return $s
}

function Test-TitleMatch([string]$Candidate, [string]$TargetTitle) {
  $a = Normalize-MatchText $Candidate
  $b = Normalize-MatchText $TargetTitle
  if (-not $a -or -not $b) { return $false }
  $minLen = [Math]::Min($a.Length, $b.Length)
  if ($minLen -ge 10 -and $a.Substring(0, 10) -eq $b.Substring(0, 10)) { return $true }
  if ($minLen -ge 8 -and ($a.Contains($b) -or $b.Contains($a))) { return $true }
  $wordsA = @($a -split ' ' | Where-Object { $_.Length -ge 4 } | Select-Object -Unique)
  $wordsB = @($b -split ' ' | Where-Object { $_.Length -ge 4 } | Select-Object -Unique)
  $shared = 0
  foreach ($w in $wordsA) {
    if ($wordsB -contains $w) { $shared += 1 }
  }
  return ($shared -ge 2)
}

function Get-EditContentText($EditEl) {
  if ($null -eq $EditEl) { return "" }
  $parts = @()
  try {
    $vp = $null
    if ($EditEl.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
      $v = $vp.Current.Value
      if ($v) { return [string]$v }
    }
  } catch {}
  try {
    $tc = New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::Text
    )
    $children = $EditEl.FindAll([System.Windows.Automation.TreeScope]::Descendants, $tc)
    for ($i = 0; $i -lt $children.Count; $i++) {
      $nm = $children.Item($i).Current.Name
      if ($nm) { $parts += $nm }
    }
  } catch {}
  return ($parts -join " ").Trim()
}

function Test-EditHasPromptSnippet($EditEl, [string]$Prompt) {
  $cur = Get-EditContentText $EditEl
  if (-not $cur) { return $false }
  $normCur = Normalize-MatchText $cur
  $normPrompt = Normalize-MatchText $Prompt
  if (-not $normPrompt) { return $false }
  if ($normPrompt.Length -ge 12) {
    $tailLen = [Math]::Min(20, $normPrompt.Length)
    $tail = $normPrompt.Substring($normPrompt.Length - $tailLen)
    if ($normCur.Contains($tail)) { return $true }
  }
  if ($normCur.Contains($normPrompt)) { return $true }
  return $false
}

function Send-PromptPayload([string]$Text, [string]$Mode) {
  if ($Mode -eq "paste") {
    [System.Windows.Forms.Clipboard]::SetText($Text)
    Start-Sleep -Milliseconds 90
    [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL), [HermesWin32]::VK_V)
  } else {
    $normalized = $Text -replace "`r`n", "`n"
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
  }
}

function Send-EnterKey {
  [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $false)
  Start-Sleep -Milliseconds 25
  [HermesWin32]::SendKey([HermesWin32]::VK_RETURN, $true)
}

function Find-ClaudeDesktopEdit($Root) {
  if ($null -eq $Root) { return $null }
  $condEdit = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  $edits = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condEdit)
  $fallback = $null
  for ($i = 0; $i -lt $edits.Count; $i++) {
    $e = $edits.Item($i)
    try {
      if (-not $e.Current.IsEnabled -or $e.Current.IsOffscreen) { continue }
      $aid = [string]$e.Current.AutomationId
      $nm = [string]$e.Current.Name
      if ($aid -eq "box" -or $nm -match "Write your prompt|Claude|Message") {
        return $e
      }
      if ($null -eq $fallback) { $fallback = $e }
    } catch {}
  }
  return $fallback
}

function Find-ClaudeDesktopSendButton($Root) {
  if ($null -eq $Root) { return $null }
  $condBtn = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $btns = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condBtn)
  for ($i = 0; $i -lt $btns.Count; $i++) {
    $b = $btns.Item($i)
    try {
      if (-not $b.Current.IsEnabled -or $b.Current.IsOffscreen) { continue }
      $nm = [string]$b.Current.Name
      if ($nm -eq "Send message" -or $nm -match "^Send(\s|$)") {
        return $b
      }
    } catch {}
  }
  return $null
}

function Find-ClaudeVscodeFrameMatch($Root, [string]$TargetTitle) {
  if ($null -eq $Root) { return $null }
  $condFrame = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::AutomationIdProperty,
    "active-frame"
  )
  $condEdit = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  $frames = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condFrame)
  $entries = @()
  for ($i = 0; $i -lt $frames.Count; $i++) {
    $f = $frames.Item($i)
    try {
      $edits = $f.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condEdit)
      $msgEdit = $null
      for ($j = 0; $j -lt $edits.Count; $j++) {
        $cand = $edits.Item($j)
        if ($cand.Current.IsEnabled -and [string]$cand.Current.Name -eq "Message input") {
          $msgEdit = $cand
          break
        }
      }
      if ($null -ne $msgEdit) {
        $entries += @{
          frame = $f
          edit = $msgEdit
          name = [string]$f.Current.Name
          offscreen = [bool]$f.Current.IsOffscreen
          focused = [bool]$msgEdit.Current.HasKeyboardFocus
        }
      }
    } catch {}
  }
  if ($entries.Count -eq 0) { return $null }
  if (-not [string]::IsNullOrWhiteSpace($TargetTitle)) {
    foreach ($ent in $entries) {
      if (Test-TitleMatch $ent.name $TargetTitle) {
        return $ent
      }
    }
  }
  return @{ entries = $entries; unmatched = $true }
}

function Find-ClaudeVscodeSendButton($Frame) {
  if ($null -eq $Frame) { return $null }
  $condBtn = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $btns = $Frame.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condBtn)
  for ($i = 0; $i -lt $btns.Count; $i++) {
    $b = $btns.Item($i)
    try {
      if ([string]$b.Current.Name -eq "Send message") {
        return $b
      }
    } catch {}
  }
  return $null
}

function Select-VscodeTabByTitle($Root, [string]$TargetTitle) {
  if ($null -eq $Root -or [string]::IsNullOrWhiteSpace($TargetTitle)) { return $false }
  $condTab = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::TabItem
  )
  $tabs = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condTab)
  for ($i = 0; $i -lt $tabs.Count; $i++) {
    $t = $tabs.Item($i)
    try {
      $nm = [string]$t.Current.Name
      if (-not (Test-TitleMatch $nm $TargetTitle)) { continue }
      $sel = $null
      if ($t.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sel)) {
        $sel.Select()
        return $true
      }
      $inv = $null
      if ($t.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) {
        $inv.Invoke()
        return $true
      }
    } catch {}
  }
  return $false
}

function Find-CopilotChatEdit($Root) {
  if ($null -eq $Root) { return $null }
  $condEdit = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Edit
  )
  $edits = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condEdit)
  for ($i = 0; $i -lt $edits.Count; $i++) {
    $e = $edits.Item($i)
    try {
      if ($e.Current.IsOffscreen -or -not $e.Current.IsEnabled) { continue }
      $nm = [string]$e.Current.Name
      if ($nm -eq "Message input") { continue }
      if ($nm -match "Chat Input|Ask Copilot|Ask anything|Chat|Copilot|Type to ask") {
        return $e
      }
    } catch {}
  }
  return $null
}

function Find-VscodeToggleChatButton($Root) {
  if ($null -eq $Root) { return $null }
  $condBtn = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $btns = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condBtn)
  for ($i = 0; $i -lt $btns.Count; $i++) {
    $b = $btns.Item($i)
    try {
      if ($b.Current.IsOffscreen -or -not $b.Current.IsEnabled) { continue }
      $nm = [string]$b.Current.Name
      if ($nm -match "^Toggle Chat|^Open Chat") {
        return $b
      }
    } catch {}
  }
  return $null
}

function Find-CopilotSendButton($Root) {
  if ($null -eq $Root) { return $null }
  $condBtn = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
    [System.Windows.Automation.ControlType]::Button
  )
  $btns = $Root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $condBtn)
  for ($i = 0; $i -lt $btns.Count; $i++) {
    $b = $btns.Item($i)
    try {
      if ($b.Current.IsOffscreen -or -not $b.Current.IsEnabled) { continue }
      $nm = [string]$b.Current.Name
      if ($nm -eq "Send message") { continue }
      if ($nm -match "^Send(\s|\(|$)") {
        return $b
      }
    } catch {}
  }
  return $null
}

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
$uiaTarget = ""
$submittedVia = ""
$handledByUia = $false
$fatalPasteError = ""

$needsClipboard = ($TypingMode -eq "paste") -or ($Shortcut -eq "vscode-claude-palette")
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
  $uiaRoot = if ($TargetKind -in @("claude-desktop", "claude-vscode", "vscode-copilot")) { Get-UiaRoot $hwnd } else { $null }

  if ($TargetKind -eq "claude-desktop" -and $null -ne $uiaRoot) {
    $edit = Find-ClaudeDesktopEdit $uiaRoot
    if ($null -eq $edit) {
      Start-Sleep -Milliseconds 250
      $edit = Find-ClaudeDesktopEdit $uiaRoot
    }
    if ($null -ne $edit) {
      $cdFocused = $false
      try { $cdFocused = [bool]$edit.Current.HasKeyboardFocus } catch {}
      if (-not $cdFocused) {
        [void](Click-UiaElementCenter $edit $hwnd $uiaRoot)
        Start-Sleep -Milliseconds 100
      }
      try { $edit.SetFocus() } catch {}
      Start-Sleep -Milliseconds 140
      $uiaTarget = "claude-desktop:" + [string]$edit.Current.Name
      Send-PromptPayload $promptText $TypingMode
      Start-Sleep -Milliseconds 360
      if ($AutoSubmit -ne 0) {
        $sendBtn = $null
        for ($poll = 0; $poll -lt 5; $poll++) {
          $sendBtn = Find-ClaudeDesktopSendButton $uiaRoot
          if ($null -ne $sendBtn) { break }
          Start-Sleep -Milliseconds 100
        }
        if ($null -ne $sendBtn -and (Invoke-UiaButton $sendBtn)) {
          $submittedVia = "uia-invoke"
          Start-Sleep -Milliseconds 450
          $stillBtn = Find-ClaudeDesktopSendButton $uiaRoot
          if ($null -ne $stillBtn -and (Test-EditHasPromptSnippet $edit $promptText)) {
            Send-EnterKey
            $submittedVia = "uia-invoke+enter"
            Start-Sleep -Milliseconds 240
          }
        } else {
          Send-EnterKey
          $submittedVia = "enter"
          Start-Sleep -Milliseconds 240
        }
      }
      $handledByUia = $true
    }
  } elseif ($TargetKind -eq "claude-vscode" -and $null -ne $uiaRoot) {
    if (-not [string]::IsNullOrWhiteSpace($PostFocusUrl)) {
      try {
        $bodyToSend = if ([string]::IsNullOrWhiteSpace($PostFocusBody)) { "{}" } else { $PostFocusBody }
        $resp = Invoke-RestMethod -Uri $PostFocusUrl -Method Post -ContentType "application/json" -Body $bodyToSend -TimeoutSec 3 -ErrorAction Stop
        if ($resp -and $resp.ok) {
          $relayFocused = $true
          Start-Sleep -Milliseconds 280
        }
      } catch {}
    }

    $match = Find-ClaudeVscodeFrameMatch $uiaRoot $SessionTitle
    if ($null -eq $match) {
      Start-Sleep -Milliseconds 200
      $match = Find-ClaudeVscodeFrameMatch $uiaRoot $SessionTitle
    }
    if ($null -ne $match -and $match.unmatched -and -not [string]::IsNullOrWhiteSpace($SessionTitle)) {
      if (Select-VscodeTabByTitle $uiaRoot $SessionTitle) {
        Start-Sleep -Milliseconds 350
        $retry = Find-ClaudeVscodeFrameMatch $uiaRoot $SessionTitle
        if ($null -ne $retry -and -not $retry.unmatched) {
          $match = $retry
        }
      }
    }
    $chosen = $null
    if ($null -ne $match -and -not $match.unmatched) {
      $chosen = $match
    } elseif ($null -ne $match -and $match.entries) {
      foreach ($ent in $match.entries) {
        if ($ent.focused) { $chosen = $ent; break }
      }
      if ($null -eq $chosen) {
        foreach ($ent in $match.entries) {
          if (-not $ent.offscreen) { $chosen = $ent; break }
        }
      }
      if ($null -eq $chosen) { $chosen = $match.entries[0] }
    }
    if ($null -ne $chosen) {
      $frame = $chosen.frame
      $edit = $chosen.edit
      $uiaTarget = "claude-vscode:" + [string]$chosen.name

      $clicked = Click-UiaElementCenter $edit $hwnd $uiaRoot
      if ($clicked) {
        Start-Sleep -Milliseconds 160
      } else {
        try { $edit.SetFocus() } catch {}
        Start-Sleep -Milliseconds 120
        if (-not $relayFocused) {
          [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL, [HermesWin32]::VK_MENU, [HermesWin32]::VK_SHIFT), [HermesWin32]::VK_Y)
          Start-Sleep -Milliseconds 280
        }
      }

      Send-PromptPayload $promptText $TypingMode
      Start-Sleep -Milliseconds 340

      $sendBtn = $null
      $pastedOk = $false
      for ($poll = 0; $poll -lt 6; $poll++) {
        $candBtn = Find-ClaudeVscodeSendButton $frame
        if ($null -ne $candBtn) {
          try {
            if ($candBtn.Current.IsEnabled) {
              $sendBtn = $candBtn
              $pastedOk = $true
              break
            }
          } catch {}
        }
        if (Test-EditHasPromptSnippet $edit $promptText) {
          $pastedOk = $true
          break
        }
        Start-Sleep -Milliseconds 100
      }

      if (-not $pastedOk) {
        $retryClicked = Click-UiaElementCenter $edit $hwnd $uiaRoot
        if (-not $retryClicked) {
          if (-not [string]::IsNullOrWhiteSpace($PostFocusUrl)) {
            try {
              $bodyToSend = if ([string]::IsNullOrWhiteSpace($PostFocusBody)) { "{}" } else { $PostFocusBody }
              $resp = Invoke-RestMethod -Uri $PostFocusUrl -Method Post -ContentType "application/json" -Body $bodyToSend -TimeoutSec 3 -ErrorAction Stop
              if ($resp -and $resp.ok) { $relayFocused = $true }
            } catch {}
          } else {
            [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL, [HermesWin32]::VK_MENU, [HermesWin32]::VK_SHIFT), [HermesWin32]::VK_Y)
          }
        }
        Start-Sleep -Milliseconds 200
        Send-PromptPayload $promptText $TypingMode
        Start-Sleep -Milliseconds 400
        for ($poll = 0; $poll -lt 6; $poll++) {
          $candBtn = Find-ClaudeVscodeSendButton $frame
          if ($null -ne $candBtn) {
            try {
              if ($candBtn.Current.IsEnabled) {
                $sendBtn = $candBtn
                $pastedOk = $true
                break
              }
            } catch {}
          }
          if (Test-EditHasPromptSnippet $edit $promptText) {
            $pastedOk = $true
            break
          }
          Start-Sleep -Milliseconds 100
        }
      }

      if (-not $pastedOk) {
        $fatalPasteError = "Prompt did not enter target conversation ($uiaTarget); Send message button remained disabled."
        $handledByUia = $true
      } elseif ($AutoSubmit -ne 0) {
        if ($null -ne $sendBtn -and (Invoke-UiaButton $sendBtn)) {
          $submittedVia = "uia-invoke"
          Start-Sleep -Milliseconds 400
          $stillBtn = Find-ClaudeVscodeSendButton $frame
          if ($null -ne $stillBtn) {
            try {
              if ($stillBtn.Current.IsEnabled) {
                if (Click-UiaElementCenter $stillBtn $hwnd $uiaRoot) {
                  $submittedVia = "uia-invoke+click"
                  Start-Sleep -Milliseconds 400
                }
                $stillBtn2 = Find-ClaudeVscodeSendButton $frame
                if ($null -ne $stillBtn2 -and $stillBtn2.Current.IsEnabled) {
                  Send-EnterKey
                  $submittedVia = "$submittedVia+enter"
                  Start-Sleep -Milliseconds 320
                }
              }
            } catch {}
          }
        } else {
          Send-EnterKey
          $submittedVia = "enter"
          Start-Sleep -Milliseconds 320
        }
        $handledByUia = $true
      } else {
        $handledByUia = $true
      }
    }
  } elseif ($TargetKind -eq "vscode-copilot" -and $null -ne $uiaRoot) {
    $chatEdit = Find-CopilotChatEdit $uiaRoot
    if ($null -eq $chatEdit) {
      $toggleBtn = Find-VscodeToggleChatButton $uiaRoot
      if ($null -ne $toggleBtn) {
        [void](Invoke-UiaButton $toggleBtn)
      } else {
        [HermesWin32]::SendChord(@([HermesWin32]::VK_CONTROL, [HermesWin32]::VK_MENU), [HermesWin32]::VK_I)
      }
      for ($poll = 0; $poll -lt 4; $poll++) {
        Start-Sleep -Milliseconds 350
        $chatEdit = Find-CopilotChatEdit $uiaRoot
        if ($null -ne $chatEdit) { break }
      }
      if ($null -eq $chatEdit) {
        try {
          $fe = [System.Windows.Automation.AutomationElement]::FocusedElement
          if ($null -ne $fe -and $fe.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and [string]$fe.Current.Name -ne "Message input") {
            $chatEdit = $fe
          }
        } catch {}
      }
    }
    if ($null -ne $chatEdit) {
      $uiaTarget = "vscode-copilot:" + [string]$chatEdit.Current.Name
      $cpClicked = Click-UiaElementCenter $chatEdit $hwnd $uiaRoot
      if ($cpClicked) {
        Start-Sleep -Milliseconds 160
      } else {
        try { $chatEdit.SetFocus() } catch {}
        Start-Sleep -Milliseconds 120
      }
      Send-PromptPayload $promptText $TypingMode
      Start-Sleep -Milliseconds 340
      $copilotSend = Find-CopilotSendButton $uiaRoot
      $copilotPasted = ($null -ne $copilotSend) -or (Test-EditHasPromptSnippet $chatEdit $promptText)
      if (-not $copilotPasted) {
        [void](Click-UiaElementCenter $chatEdit $hwnd $uiaRoot)
        Start-Sleep -Milliseconds 150
        Send-PromptPayload $promptText $TypingMode
        Start-Sleep -Milliseconds 360
        $copilotSend = Find-CopilotSendButton $uiaRoot
        $copilotPasted = ($null -ne $copilotSend) -or (Test-EditHasPromptSnippet $chatEdit $promptText)
      }
      if (-not $copilotPasted) {
        $fatalPasteError = "Prompt did not enter target VS Code Copilot chatbox ($uiaTarget)."
      } elseif ($AutoSubmit -ne 0) {
        if ($null -ne $copilotSend -and (Invoke-UiaButton $copilotSend)) {
          $submittedVia = "uia-invoke"
          Start-Sleep -Milliseconds 350
          if (Test-EditHasPromptSnippet $chatEdit $promptText) {
            Send-EnterKey
            $submittedVia = "uia-invoke+enter"
            Start-Sleep -Milliseconds 220
          }
        } else {
          Send-EnterKey
          $submittedVia = "enter"
          Start-Sleep -Milliseconds 220
        }
      }
      $handledByUia = $true
    }
  }

  if (-not $handledByUia) {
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
        Send-EnterKey
        Start-Sleep -Milliseconds 550
      }
    }

    Send-PromptPayload $promptText $TypingMode
    if ($TypingMode -eq "paste") {
      Start-Sleep -Milliseconds 240
    } else {
      Start-Sleep -Milliseconds 100
    }
    if ($AutoSubmit -ne 0) {
      Send-EnterKey
      $submittedVia = "enter"
    }
    Start-Sleep -Milliseconds 280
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

if (-not [string]::IsNullOrEmpty($fatalPasteError)) {
  Write-Result -Ok $false -PidValue $resolvedPid -HwndValue $hwnd.ToInt64() -WindowTitle $winTitle -Mode $TypingMode -RelayFocused $relayFocused -UiaTarget $uiaTarget -ErrorMessage $fatalPasteError
  exit 4
}

Write-Result -Ok $true -PidValue $resolvedPid -HwndValue $hwnd.ToInt64() -WindowTitle $winTitle -Mode $TypingMode -CharsSent $promptText.Length -RelayFocused $relayFocused -UiaTarget $uiaTarget -SubmittedVia $submittedVia
