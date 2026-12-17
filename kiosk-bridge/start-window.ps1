$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
public static class BridgeOutput {
  public static readonly ConcurrentQueue<string> Lines = new ConcurrentQueue<string>();
  public static void Attach(Process process) {
    process.OutputDataReceived += OnData;
    process.ErrorDataReceived += OnData;
    process.BeginOutputReadLine();
    process.BeginErrorReadLine();
  }
  static void OnData(object sender, DataReceivedEventArgs e) {
    if (!string.IsNullOrEmpty(e.Data)) Lines.Enqueue(e.Data);
  }
}
"@
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WindowsLogon {
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool LogonUser(string user, string domain, string password, int logonType, int provider, out IntPtr token);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool CloseHandle(IntPtr handle);
  public static bool Check(string domain, string user, string password) {
    IntPtr token;
    if (LogonUser(user, domain, password, 3, 0, out token)) {
      CloseHandle(token);
      return true;
    }
    int error = Marshal.GetLastWin32Error();
    if (error != 1385 && error != 1327) return false;
    if (LogonUser(user, domain, password, 2, 0, out token)) {
      CloseHandle(token);
      return true;
    }
    return false;
  }
}
"@

$script:allowClose = $false
$script:asking = $false
$script:closeNow = $false

function Test-CurrentWindowsPassword([string]$password) {
  $name = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $parts = $name.Split('\', 2)
  if ($parts.Length -eq 2) {
    return [WindowsLogon]::Check($parts[0], $parts[1], $password)
  }
  return [WindowsLogon]::Check('.', $name, $password)
}

function Confirm-CloseWithWindowsPassword {
  $dialog = New-Object System.Windows.Forms.Form
  $dialog.Text = 'بستن برنامه'
  $dialog.FormBorderStyle = 'FixedDialog'
  $dialog.StartPosition = 'CenterParent'
  $dialog.ClientSize = New-Object System.Drawing.Size(440, 168)
  $dialog.MaximizeBox = $false
  $dialog.MinimizeBox = $false
  $dialog.ShowInTaskbar = $false
  $dialog.TopMost = $true
  $dialog.RightToLeft = 'Yes'
  $dialog.RightToLeftLayout = $true
  $dialog.Font = New-Object System.Drawing.Font('Tahoma', 10)

  $label = New-Object System.Windows.Forms.Label
  $label.Text = 'برای بستن برنامه، رمز ورود ویندوز همین کاربر را وارد کنید.'
  $label.AutoSize = $false
  $label.SetBounds(16, 16, 408, 48)

  $passwordBox = New-Object System.Windows.Forms.TextBox
  $passwordBox.UseSystemPasswordChar = $true
  $passwordBox.SetBounds(16, 72, 408, 28)

  $ok = New-Object System.Windows.Forms.Button
  $ok.Text = 'تایید'
  $ok.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $ok.SetBounds(214, 116, 96, 34)

  $cancel = New-Object System.Windows.Forms.Button
  $cancel.Text = 'انصراف'
  $cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
  $cancel.SetBounds(322, 116, 102, 34)

  $dialog.Controls.AddRange(@($label, $passwordBox, $ok, $cancel))
  $dialog.AcceptButton = $ok
  $dialog.CancelButton = $cancel
  $answer = $dialog.ShowDialog($form)
  $password = $passwordBox.Text
  $passwordBox.Text = ''
  $dialog.Dispose()
  if ($answer -ne [System.Windows.Forms.DialogResult]::OK) { return $false }
  if (Test-CurrentWindowsPassword $password) { return $true }
  [System.Windows.Forms.MessageBox]::Show(
    'رمز ورود ویندوز نادرست است. برنامه باز می‌ماند.',
    'بستن برنامه',
    [System.Windows.Forms.MessageBoxButtons]::OK,
    [System.Windows.Forms.MessageBoxIcon]::Warning
  ) | Out-Null
  return $false
}

$root = Split-Path -Parent $MyInvocation.MyCommand.Path

$form = New-Object System.Windows.Forms.Form
$form.Text = 'اتصال کارتخوان'
$form.StartPosition = 'CenterScreen'
$form.ClientSize = New-Object System.Drawing.Size(740, 380)
$form.MinimumSize = New-Object System.Drawing.Size(480, 240)
$form.RightToLeft = 'Yes'
$form.RightToLeftLayout = $true
$form.BackColor = [System.Drawing.Color]::FromArgb(16, 20, 28)

$panel = New-Object System.Windows.Forms.Panel
$panel.Dock = 'Fill'
$panel.Padding = New-Object System.Windows.Forms.Padding(18, 14, 18, 14)
$panel.BackColor = $form.BackColor

$box = New-Object System.Windows.Forms.TextBox
$box.Multiline = $true
$box.ReadOnly = $true
$box.ScrollBars = 'Vertical'
$box.Dock = 'Fill'
$box.BorderStyle = 'None'
$box.BackColor = $form.BackColor
$box.ForeColor = [System.Drawing.Color]::FromArgb(236, 242, 247)
$box.Font = New-Object System.Drawing.Font('Tahoma', 15)
$box.RightToLeft = 'Yes'
$panel.Controls.Add($box)
$form.Controls.Add($panel)

$node = $null
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = 'node'
$psi.Arguments = 'src\main.js'
$psi.WorkingDirectory = $root
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.CreateNoWindow = $true
$utf8 = New-Object System.Text.UTF8Encoding $false
$psi.StandardOutputEncoding = $utf8
$psi.StandardErrorEncoding = $utf8

try {
  $node = New-Object System.Diagnostics.Process
  $node.StartInfo = $psi
  [void]$node.Start()
  [BridgeOutput]::Attach($node)
} catch {
  [BridgeOutput]::Lines.Enqueue('برنامه Node.js پیدا نشد. هنگام نصب، افزودن به PATH را انتخاب کنید.')
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 150
$timer.Add_Tick({
  $line = $null
  while ([BridgeOutput]::Lines.TryDequeue([ref]$line)) {
    $box.AppendText($line + [Environment]::NewLine)
  }
  if ($box.Lines.Count -gt 220) {
    $box.Lines = @($box.Lines | Select-Object -Last 160)
    $box.SelectionStart = $box.TextLength
    $box.ScrollToCaret()
  }
  if ($script:closeNow) {
    $script:closeNow = $false
    $script:allowClose = $true
    $form.Close()
  }
})
$timer.Start()

$form.Add_FormClosing({
  param($sender, $eventArgs)
  if ($eventArgs.CloseReason -eq [System.Windows.Forms.CloseReason]::WindowsShutDown) {
    $script:allowClose = $true
  }
  if ($script:allowClose) {
    $timer.Stop()
    try { if ($node -and -not $node.HasExited) { $node.Kill() } } catch {}
    return
  }
  $eventArgs.Cancel = $true
  if ($script:asking) { return }
  $script:asking = $true
  try {
    if (Confirm-CloseWithWindowsPassword) { $script:closeNow = $true }
  } finally {
    $script:asking = $false
  }
})

[void]$form.ShowDialog()
$timer.Dispose()
try { if ($node) { $node.Kill() } } catch {}
