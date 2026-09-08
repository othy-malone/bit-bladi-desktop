import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";

/**
 * The PowerShell script is embedded as a string, not shipped as a separate
 * .ps1 file next to this one — @vercel/nft (the tool build-desktop.mjs uses
 * to trace which files belong in the packaged desktop app) only follows the
 * JS/TS import graph, so a sibling .ps1 file would silently work in dev and
 * then simply not exist in the shipped bundle (§ the exact class of bug the
 * hand-rolled HTTP client and the materialized-node_modules fix elsewhere
 * in this codebase were both written to avoid). Embedding it here means
 * there is nothing extra to trace or copy.
 *
 * Uses the Windows print spooler's RAW datatype (the long-established
 * "RawPrinterHelper" WinSpool P/Invoke pattern) to send bytes to whatever
 * printer Windows has installed under `windowsPrinterName`, completely
 * bypassing GDI text/graphics interpretation — this is the only way to
 * reach a printer with no network address of its own (USB, LPT, or any
 * other locally installed printer; a real Xprinter XP-80 over USB is what
 * this was built for, product decision 2026-09-07).
 */
const PRINT_SCRIPT = String.raw`
param(
    [Parameter(Mandatory = $true)][string]$PrinterName,
    [Parameter(Mandatory = $true)][string]$FilePath
)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public class BitBladiRawPrinter
{
    [StructLayout(LayoutKind.Sequential)]
    public class DOCINFOA
    {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

    [DllImport("winspool.drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

    public static void SendBytesToPrinter(string printerName, byte[] bytes)
    {
        IntPtr hPrinter;
        if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero))
        {
            throw new InvalidOperationException("OpenPrinter failed for '" + printerName + "' (Win32 error " + Marshal.GetLastWin32Error() + ") - check the printer name matches exactly what Windows shows in Settings > Printers.");
        }
        try
        {
            DOCINFOA di = new DOCINFOA();
            di.pDocName = "Bit Bladi";
            di.pDataType = "RAW";
            if (!StartDocPrinter(hPrinter, 1, di))
            {
                throw new InvalidOperationException("StartDocPrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");
            }
            try
            {
                if (!StartPagePrinter(hPrinter))
                {
                    throw new InvalidOperationException("StartPagePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");
                }
                IntPtr pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
                try
                {
                    Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);
                    int dwWritten;
                    if (!WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out dwWritten))
                    {
                        throw new InvalidOperationException("WritePrinter failed (Win32 error " + Marshal.GetLastWin32Error() + ")");
                    }
                    if (dwWritten != bytes.Length)
                    {
                        throw new InvalidOperationException("Only wrote " + dwWritten + " of " + bytes.Length + " bytes");
                    }
                }
                finally
                {
                    Marshal.FreeCoTaskMem(pUnmanagedBytes);
                }
                EndPagePrinter(hPrinter);
            }
            finally
            {
                EndDocPrinter(hPrinter);
            }
        }
        finally
        {
            ClosePrinter(hPrinter);
        }
    }
}
"@

try {
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    [BitBladiRawPrinter]::SendBytesToPrinter($PrinterName, $bytes)
    Write-Output "OK"
    exit 0
}
catch {
    Write-Error $_.Exception.Message
    exit 1
}
`;

/**
 * Sends a payload to a Windows-installed printer (USB, LPT, or anything
 * else with no network address) via the print spooler's RAW datatype.
 * Windows-only — the caller (PrinterService.dispatchToPrinter) is
 * responsible for only reaching here when connectionType is "WINDOWS",
 * which only makes sense on this platform in the first place.
 */
export async function sendToWindowsPrinter(
  printerName: string,
  payload: Buffer,
  timeoutMs = 10_000
): Promise<{ success: boolean; reason?: string }> {
  if (process.platform !== "win32") {
    return { success: false, reason: "Windows-installed printers are only supported when running on Windows" };
  }

  const scriptPath = path.join(os.tmpdir(), `bitbladi-print-${crypto.randomUUID()}.ps1`);
  const payloadPath = path.join(os.tmpdir(), `bitbladi-print-${crypto.randomUUID()}.bin`);

  try {
    await fs.writeFile(scriptPath, PRINT_SCRIPT, "utf-8");
    await fs.writeFile(payloadPath, payload);

    return await new Promise((resolve) => {
      execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-PrinterName", printerName, "-FilePath", payloadPath],
        { timeout: timeoutMs, windowsHide: true },
        (error, _stdout, stderr) => {
          if (error) {
            resolve({ success: false, reason: (stderr || error.message).trim().split("\n")[0] });
            return;
          }
          resolve({ success: true });
        }
      );
    });
  } catch (err) {
    return { success: false, reason: err instanceof Error ? err.message : "Windows printer error" };
  } finally {
    await fs.unlink(scriptPath).catch(() => undefined);
    await fs.unlink(payloadPath).catch(() => undefined);
  }
}
