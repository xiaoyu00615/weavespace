# Test-only presenter. Project and actions are fixed synthetic labels.
$ErrorActionPreference = 'Stop'
try {
    $encoded = [Console]::ReadLine()
    if (!$encoded -or $encoded.Length -gt 128) { exit 2 }
    $action = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded))
    if ($action -ceq 'grant') {
        $actionLabel = '允许 AI 访问此测试项目'
    } elseif ($action -ceq 'revoke') {
        $actionLabel = '撤销 AI 对此测试项目的访问'
    } else { exit 2 }
    if (![Environment]::UserInteractive -or [Diagnostics.Process]::GetCurrentProcess().SessionId -le 0) { exit 2 }

    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $form = New-Object System.Windows.Forms.Form
    try {
        $form.Text = 'WeaveSpace | 项目授权验收（仅测试）'
        $form.StartPosition = 'CenterScreen'
        $form.FormBorderStyle = 'FixedDialog'
        $form.ShowInTaskbar = $true
        $form.TopMost = $true
        $form.MinimizeBox = $false
        $form.MaximizeBox = $false
        $form.AutoScaleMode = 'Dpi'
        $form.AutoSize = $true
        $form.AutoSizeMode = 'GrowAndShrink'

        $layout = New-Object System.Windows.Forms.FlowLayoutPanel
        $layout.FlowDirection = 'TopDown'
        $layout.WrapContents = $false
        $layout.AutoSize = $true
        $layout.Padding = New-Object System.Windows.Forms.Padding -ArgumentList 18
        $form.Controls.Add($layout)
        $label = New-Object System.Windows.Forms.Label
        $label.AutoSize = $true
        $label.Text = "项目：AUTH-04B2 示例项目`r`n操作：$actionLabel`r`n仅影响临时测试数据，不改变真实项目。"
        $layout.Controls.Add($label)

        $buttons = New-Object System.Windows.Forms.FlowLayoutPanel
        $buttons.AutoSize = $true
        $buttons.WrapContents = $false
        $layout.Controls.Add($buttons)
        $deny = New-Object System.Windows.Forms.Button
        $deny.Text = '拒绝'
        $deny.AutoSize = $true
        $deny.DialogResult = 'Cancel'
        $buttons.Controls.Add($deny)
        $allow = New-Object System.Windows.Forms.Button
        $allow.Text = '确认此操作'
        $allow.AutoSize = $true
        $allow.DialogResult = 'Yes'
        $buttons.Controls.Add($allow)
        $form.CancelButton = $deny
        $form.ActiveControl = $deny

        if ($form.ShowDialog() -eq [System.Windows.Forms.DialogResult]::Yes) {
            [Console]::Write('APPROVED')
            exit 0
        }
        exit 1
    } finally {
        $form.Dispose()
    }
} catch { exit 2 }
