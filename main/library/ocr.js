// Reading a title card's text (docs/design/20 C12.1 "OCR (optional)"). Two pieces:
// - grabFrames: a few still frames of a stretch of a file, written as PNGs to a temp folder, for any reader
//   (this file's Windows reader, or a plugin's through the renderer);
// - windowsOcr: the operating system's own OCR (Windows.Media.Ocr) through a short PowerShell script, so
//   nothing is downloaded. Windows 10 and later only; elsewhere it reports itself unavailable.
// Opt-in through the `import-ocr` setting; nothing here runs unless the importer asks.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// How long one ffmpeg grab or one OCR run may take.
const GRAB_TIMEOUT_MS = 30 * 1000;
const OCR_TIMEOUT_MS = 30 * 1000;
// The widest frame read: small rips are doubled (OCR reads larger text better), big ones are kept.
const MAX_WIDTH = 1920;

// The PowerShell side. Windows PowerShell 5.1 projects WinRT types; AsTask turns each async call into a
// Task it can wait on. The image path comes in as an argument, never inside the script text.
const OCR_SCRIPT = `param([string]$Path)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Wait-Op($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait() | Out-Null; $task.Result }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { Write-Output '#NOENGINE'; exit 0 }
$file = Wait-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
$stream = Wait-Op ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Wait-Op ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Wait-Op ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Wait-Op ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$stream.Dispose()
foreach ($line in $result.Lines) { Write-Output $line.Text }
`;

/**
 * Runs a program and collects its output.
 * @param {string} cmd The program.
 * @param {Array<string>} args Its arguments.
 * @param {number} timeoutMs Give up after this long.
 * @returns {Promise<{code: ?number, stdout: string}>} Its exit code (null when it couldn't run or timed out) and output.
 */
function run(cmd, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      resolve({ code: null, stdout: '' });
      return;
    }
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (e) { /* not permitted: run at normal */ }
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch (e) { /* gone */ } }, timeoutMs);
    child.on('error', () => { clearTimeout(timer); resolve({ code: null, stdout: '' }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: timedOut ? null : code, stdout: Buffer.concat(chunks).toString('utf8') }); });
  });
}

/**
 * Still frames of a stretch of a file, as PNGs in a new temp folder.
 * @param {string} ffmpegPath The ffmpeg binary.
 * @param {string} ref The media file.
 * @param {number} startS Where the stretch starts, seconds.
 * @param {number} durS How long it is, seconds.
 * @param {number} [count=3] How many frames, spread across it.
 * @returns {Promise<{dir: ?string, frames: Array<string>}>} The folder (remove it when done) and the frames' paths.
 */
async function grabFrames(ffmpegPath, ref, startS, durS, count = 3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-card-'));
  const frames = [];
  for (let i = 0; i < count; i += 1) {
    const at = Math.max(0, startS + (durS * (i + 0.5)) / count);
    const out = path.join(dir, `card-${i}.png`);
    // eslint-disable-next-line no-await-in-loop -- one frame at a time
    const { code } = await run(ffmpegPath, ['-hide_banner', '-nostdin', '-y', '-ss', String(at), '-i', ref, '-frames:v', '1', '-an', '-sn',
      '-vf', `scale='min(${MAX_WIDTH},iw*2)':-2`, out], GRAB_TIMEOUT_MS);
    if (code === 0 && fs.existsSync(out)) frames.push(out);
  }
  return { dir, frames };
}

/**
 * Removes a folder grabFrames made.
 * @param {?string} dir The folder.
 */
function removeFrames(dir) {
  if (!dir || !path.basename(dir).startsWith('rerun-card-')) return;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* left for the system's temp cleanup */ }
}

// The script, written once per session.
let scriptPath = null;
/**
 * The OCR script's path, written to the temp folder the first time.
 * @returns {string} Its path.
 */
function ocrScript() {
  if (scriptPath && fs.existsSync(scriptPath)) return scriptPath;
  scriptPath = path.join(os.tmpdir(), `rerun-ocr-${process.pid}.ps1`);
  fs.writeFileSync(scriptPath, `${String.fromCharCode(0xFEFF)}${OCR_SCRIPT}`, 'utf8');
  return scriptPath;
}

/**
 * Whether Windows' own OCR can be used here.
 * @param {string} [platform=process.platform] The platform.
 * @returns {boolean} True on Windows.
 */
function windowsOcrAvailable(platform = process.platform) {
  return platform === 'win32';
}

/**
 * The text Windows' own OCR reads in an image, line by line.
 * @param {string} pngPath The image.
 * @param {object} [opts] Options.
 * @param {Function} [opts.runner=run] Runs a program (tests).
 * @returns {Promise<?Array<string>>} The lines (empty when it read nothing), or null when OCR isn't
 *   available (not Windows, or no OCR language installed).
 */
async function windowsOcr(pngPath, { runner = run } = {}) {
  if (!windowsOcrAvailable()) return null;
  const { code, stdout } = await runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ocrScript(), '-Path', pngPath], OCR_TIMEOUT_MS);
  if (code !== 0) return null;
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0] === '#NOENGINE') return null;
  return lines;
}

module.exports = { grabFrames, removeFrames, windowsOcr, windowsOcrAvailable, OCR_SCRIPT };
