# Acai dictation helper (Windows). Reads the keyboard state and sends Ctrl+V for the app.
# The app writes one command per line on standard input, "<id> <command> [arguments]", and reads one answer per line,
# "<id> ok [data]" or "<id> error <reason>". It ends when its input closes. It records nothing and stores nothing:
# it only answers whether the keys of the dictation shortcut are down.
#
#   ping                     -> ok
#   held <combo>             -> ok 1 | ok 0
#   wait <milliseconds> <combo> -> ok released | ok esc | ok held
#   window                   -> ok <handle of the window in front>:<name the system gives the field with the keyboard, or nothing>
#   check                    -> ok <size of one key record handed to SendInput>
#   mark                     -> ok <number that changes whenever the clipboard does; its content is not read>
#   paste <window> <mark>    -> ok | ok unchecked (the field could not be looked at in time) | error moved | error password | error changed | error keys_held | error elevated | error failed
#                               <window> is what "window" answered
#
# <combo> is virtual key codes separated by commas; "91|92" means either one. Keep this file in plain ASCII:
# Windows PowerShell reads a script without a byte order mark in the machine's own code page.

$ErrorActionPreference = 'Stop'

# the accessibility layer, to know which field has the keyboard and whether it is for a password
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase

Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;

public static class AcaiKeys {
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  // the two unused fields give the record the size of the largest kind of input the system knows
  [StructLayout(LayoutKind.Sequential)] struct KeyRecord { public ushort key; public ushort scan; public uint flags; public uint time; public IntPtr extra; public uint unused1; public uint unused2; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public KeyRecord record; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);

  const int Escape = 0x1B;
  // Shift, Ctrl, Alt, left and right Windows keys
  static readonly int[] Modifiers = { 0x10, 0x11, 0x12, 0x5B, 0x5C };

  static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }

  public static bool Held(string combo) {
    foreach (string group in combo.Split(',')) {
      bool any = false;
      foreach (string key in group.Split('|')) any |= Down(int.Parse(key));
      if (!any) return false;
    }
    return true;
  }

  public static string Wait(int milliseconds, string combo) {
    DateTime end = DateTime.UtcNow.AddMilliseconds(milliseconds);
    while (true) {
      if (Down(Escape)) return "esc";
      if (!Held(combo)) return "released";
      if (DateTime.UtcNow >= end) return "held";
      Thread.Sleep(20);
    }
  }

  static bool AnyModifierDown() {
    foreach (int key in Modifiers) if (Down(key)) return true;
    return false;
  }

  // a program running as administrator ignores keys sent by one that is not, without saying so
  static bool Unreachable(IntPtr window) {
    uint id;
    GetWindowThreadProcessId(window, out id);
    IntPtr process = OpenProcess(0x1000, false, id);
    if (process == IntPtr.Zero) return Marshal.GetLastWin32Error() == 5;
    IntPtr token;
    bool opened = OpenProcessToken(process, 0x0008, out token);
    int error = Marshal.GetLastWin32Error();
    if (opened) CloseHandle(token);
    CloseHandle(process);
    return !opened && error == 5;
  }

  public static int Size() { return Marshal.SizeOf(typeof(Input)); }

  static Input Key(ushort key, bool up) {
    Input input = new Input();
    input.type = 1;
    input.record.key = key;
    input.record.scan = (ushort)MapVirtualKey(key, 0);
    input.record.flags = up ? 2u : 0u;
    return input;
  }

  static bool Send(params Input[] inputs) { return SendInput((uint)inputs.Length, inputs, Size()) == inputs.Length; }

  // the field with the keyboard, as the accessibility layer names it, and whether it takes a password. A pane or a
  // window is no field: it is what a program shows before it has described its contents, so it gets no name. The tests
  // put a stand-in between the two marks.
  // <look>
  static string[] Read() {
    AutomationElement element = AutomationElement.FocusedElement;
    ControlType type = element.Current.ControlType;
    int[] id = type == ControlType.Pane || type == ControlType.Window ? null : element.GetRuntimeId();
    string name = id == null ? "" : string.Join(".", Array.ConvertAll(id, n => n.ToString()));
    return new string[] { name, element.Current.IsPassword ? "password" : "" };
  }
  // </look>

  // nothing when it cannot be told in time, because a program that does not answer must not hold the dictation; the
  // third answer says whether it was looked at
  static string[] Focused() {
    Task<string[]> look = Task.Factory.StartNew(() => {
      try {
        string[] read = Read();
        return new string[] { read[0], read[1], "seen" };
      } catch (Exception) { return new string[] { "", "", "" }; }
    });
    return look.Wait(700) ? look.Result : new string[] { "", "", "" };
  }

  public static string Front() {
    long window = GetForegroundWindow().ToInt64();
    return window == 0 ? "0" : window + ":" + Focused()[0];
  }

  public static uint Mark() { return GetClipboardSequenceNumber(); }

  // only into the window and field the person was dictating into, never into a password field, and only what the app
  // put on the clipboard
  public static string Paste(string target, uint mark) {
    string[] expected = target.Split(':');
    // Ctrl+V with Alt or Shift still down would be another command
    DateTime end = DateTime.UtcNow.AddMilliseconds(2000);
    while (AnyModifierDown()) {
      if (DateTime.UtcNow >= end) return "error keys_held";
      Thread.Sleep(20);
    }
    IntPtr window = GetForegroundWindow();
    if (window == IntPtr.Zero) return "error failed";
    if (window.ToInt64() != long.Parse(expected[0])) return "error moved";
    if (Unreachable(window)) return "error elevated";
    string[] now = Focused();
    if (now[1] == "password") return "error password";
    // a browser or a form is one window with many fields
    if (expected.Length > 1 && expected[1] != "" && now[0] != "" && now[0] != expected[1]) return "error moved";
    if (mark != 0 && GetClipboardSequenceNumber() != mark) return "error changed";
    // looking takes a while, in which another window can come to the front or a key go down
    if (GetForegroundWindow() != window) return "error moved";
    if (AnyModifierDown()) return "error keys_held";
    // all in one call, so nothing comes between and Ctrl cannot be left down
    if (Send(Key(0x11, false), Key(0x56, false), Key(0x56, true), Key(0x11, true))) return now[2] == "seen" ? "ok" : "ok unchecked";
    Send(Key(0x56, true), Key(0x11, true));
    return "error failed";
  }
}
'@

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $part = $line.Trim().Split(' ')
  if ($part.Length -lt 2) { continue }
  $id = $part[0]
  try {
    switch ($part[1]) {
      # looking once now keeps the first dictation from finding the accessibility layer still loading
      'ping' { $null = [AcaiKeys]::Front(); $answer = 'ok' }
      'check' { $answer = 'ok ' + [AcaiKeys]::Size() }
      'held' { $answer = 'ok ' + [int][AcaiKeys]::Held($part[2]) }
      'wait' { $answer = 'ok ' + [AcaiKeys]::Wait([int]$part[2], $part[3]) }
      'window' { $answer = 'ok ' + [AcaiKeys]::Front() }
      'mark' { $answer = 'ok ' + [AcaiKeys]::Mark() }
      'paste' { $answer = [AcaiKeys]::Paste($part[2], [uint32]$part[3]) }
      default { $answer = 'error unknown' }
    }
  } catch { $answer = 'error failed' }
  [Console]::Out.WriteLine("$id $answer")
  [Console]::Out.Flush()
}
