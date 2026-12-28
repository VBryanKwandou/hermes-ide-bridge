import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function readFileTail(filePath, maxBytes = 131072) {
  let fd = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return { text: '', size: stat.size, mtimeMs: stat.mtimeMs };
    }
    const readLen = Math.min(maxBytes, stat.size);
    const startOffset = Math.max(0, stat.size - readLen);
    const buf = Buffer.alloc(readLen);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, readLen, startOffset);
    let text = buf.toString('utf8', 0, bytesRead);
    if (startOffset > 0) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    return { text, size: stat.size, mtimeMs: stat.mtimeMs };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function readFileHead(filePath, maxBytes = 32768) {
  let fd = null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return { text: '', size: stat.size, mtimeMs: stat.mtimeMs };
    }
    const readLen = Math.min(maxBytes, stat.size);
    const buf = Buffer.alloc(readLen);
    fd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
    return { text: buf.toString('utf8', 0, bytesRead), size: stat.size, mtimeMs: stat.mtimeMs };
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

export function formatShortModel(model) {
  const raw = String(model || '').trim();
  if (!raw) return '';
  let s = raw.replace(/^[^/]+\//, '');
  s = s.replace(/-20\d{6}$/, '');
  s = s.replace(/^claude-/, '');
  s = s.replace(/^gemini-/, 'gemini-');
  if (s.length > 22) s = `${s.slice(0, 20)}..`;
  return s;
}

export function cleanSnippet(input, maxLen = 140) {
  if (typeof input !== 'string') return '';
  const collapsed = input.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen - 3)}...` : collapsed;
}

export function formatRelativeAgo(timestampMs, nowMs = Date.now()) {
  if (!timestampMs || !Number.isFinite(timestampMs)) return 'unknown';
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

export function mapProcessToProvider(processName) {
  const lower = String(processName || '').toLowerCase();
  if (lower === 'antigravity ide' || lower === 'antigravity') return 'antigravity';
  if (lower === 'code' || lower === 'code - insiders') return 'vscode';
  if (lower === 'cursor') return 'cursor';
  if (lower === 'kiro') return 'kiro';
  if (lower === 'claude') return 'claude-desktop';
  if (lower === 'windowsterminal') return 'claude-code';
  return null;
}

export function matchClaudeWindow(sess, providerWins = [], vscWins = []) {
  const wsName = sess?.workspaceName || (sess?.workspace ? sess.workspace.split(/[\\/]/).filter(Boolean).pop() : '');
  const base = String(wsName || '').toLowerCase();
  const titlePrefix = String(sess?.title || '').slice(0, 16).trim().toLowerCase();
  const nonDesktopWins = providerWins.filter((w) => {
    const proc = String(w?.processName || '').toLowerCase();
    return proc !== 'claude' && w?.provider !== 'claude-desktop';
  });

  if (base) {
    const vscByWs = vscWins.find((w) => String(w.title || '').toLowerCase().includes(base));
    if (vscByWs) return vscByWs;
  }
  if (titlePrefix.length >= 6) {
    const vscByTitle = vscWins.find((w) => String(w.title || '').toLowerCase().includes(titlePrefix));
    if (vscByTitle) return vscByTitle;
  }
  if (base) {
    const provByWs = nonDesktopWins.find((w) => String(w.title || '').toLowerCase().includes(base));
    if (provByWs) return provByWs;
  }
  if (vscWins.length > 0) return vscWins[0];
  const termWin = nonDesktopWins.find((w) => String(w.processName || '').toLowerCase() === 'windowsterminal');
  if (termWin) return termWin;
  return nonDesktopWins[0] || null;
}

export function decodeWorkspaceUri(uri) {
  if (!uri || typeof uri !== 'string') return '';
  if (!uri.startsWith('file://')) return uri;
  try {
    const parsed = new URL(uri);
    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[a-zA-Z]:/.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return pathname.replace(/\//g, '\\');
  } catch {
    return uri;
  }
}

let cachedWindows = [];
let cachedWindowsAt = 0;

export async function listActiveIdeWindows() {
  if (cachedWindows.length > 0 && Date.now() - cachedWindowsAt < 15000) {
    return cachedWindows;
  }
  const psScript = [
    "$src = @'",
    "using System;",
    "using System.Collections.Generic;",
    "using System.Runtime.InteropServices;",
    "using System.Text;",
    "public static class HermesEnumWin {",
    "  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);",
    '  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);',
    '  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int n);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
    '  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
    '  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }',
    "  public static string[] ListAll() {",
    "    var res = new List<string>();",
    "    EnumWindows((h, l) => {",
    "      if (!IsWindowVisible(h)) return true;",
    "      var sb = new StringBuilder(512);",
    "      int len = GetWindowText(h, sb, 512);",
    "      if (len <= 0) return true;",
    "      string t = sb.ToString().Trim();",
    "      if (t.Length == 0) return true;",
    "      uint pid;",
    "      GetWindowThreadProcessId(h, out pid);",
    "      RECT r;",
    "      GetWindowRect(h, out r);",
    "      int w = Math.Max(0, r.Right - r.Left);",
    "      int ht = Math.Max(0, r.Bottom - r.Top);",
    '      res.Add(pid + "\\t" + h.ToInt64() + "\\t" + w + "\\t" + ht + "\\t" + t);',
    "      return true;",
    "    }, IntPtr.Zero);",
    "    return res.ToArray();",
    "  }",
    "}",
    "'@",
    '$dllDir = Join-Path $env:LOCALAPPDATA "hermes-bridge"',
    '$dllPath = Join-Path $dllDir "HermesEnumWin.v2.dll"',
    "$loaded = $false",
    "if (Test-Path -LiteralPath $dllPath) { try { Add-Type -Path $dllPath -ErrorAction Stop | Out-Null; $loaded = $true } catch {} }",
    "if (-not $loaded) { try { New-Item -ItemType Directory -Force -Path $dllDir | Out-Null; Add-Type -TypeDefinition $src -Language CSharp -OutputAssembly $dllPath -ErrorAction Stop | Out-Null; Add-Type -Path $dllPath -ErrorAction Stop | Out-Null; $loaded = $true } catch {} }",
    "if (-not $loaded) { Add-Type -TypeDefinition $src -Language CSharp -ErrorAction Stop | Out-Null }",
    "$pm = @{}",
    "[System.Diagnostics.Process]::GetProcesses() | ForEach-Object { if ($_.ProcessName -match 'Antigravity|Code|Cursor|Kiro|WindowsTerminal|claude') { $pm[$_.Id] = $_.ProcessName } }",
    "$out = @()",
    "foreach ($row in [HermesEnumWin]::ListAll()) {",
    "  $p = $row -split \"`t\", 5",
    "  if ($p.Length -lt 5) { continue }",
    "  $pidVal = [int]$p[0]",
    "  if ($pm.ContainsKey($pidVal)) {",
    "    $out += [PSCustomObject]@{ ProcessName = $pm[$pidVal]; Id = $pidVal; Hwnd = [long]$p[1]; Width = [int]$p[2]; Height = [int]$p[3]; MainWindowTitle = $p[4] }",
    "  }",
    "}",
    "if ($out.Count -gt 0) { $out | ConvertTo-Json -Compress }"
  ].join('\n');
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 15000, windowsHide: true, maxBuffer: 512 * 1024 }
    );
    const trimmed = String(stdout || '').trim();
    if (!trimmed) {
      cachedWindows = [];
      cachedWindowsAt = Date.now();
      return [];
    }
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const mapped = list
      .map((item) => {
        const provider = mapProcessToProvider(item.ProcessName);
        if (!provider) return null;
        return {
          provider,
          processName: String(item.ProcessName || ''),
          pid: Number(item.Id) || 0,
          hwnd: Number(item.Hwnd) || 0,
          width: Number(item.Width) || 0,
          height: Number(item.Height) || 0,
          title: String(item.MainWindowTitle || '')
        };
      })
      .filter(Boolean);
    cachedWindows = mapped;
    cachedWindowsAt = Date.now();
    return mapped;
  } catch {
    return cachedWindows;
  }
}
