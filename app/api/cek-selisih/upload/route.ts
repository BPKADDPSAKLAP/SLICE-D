
import { NextResponse } from "next/server";
import { getCurrentProfile } from "@/lib/permissions";

export const runtime = "nodejs";

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const MIME_TYPES: Record<string, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  json: "application/json",
  gz: "application/gzip",
};

export async function POST(request: Request) {
  try {
    // 1. Periksa pengguna dan hak akses.
    const profile = await getCurrentProfile();

    if (!profile || !profile.aktif) {
      return NextResponse.json(
        { ok: false, error: "Sesi login tidak valid." },
        { status: 401 }
      );
    }

    if (profile.role !== "admin") {
      return NextResponse.json(
        { ok: false, error: "Akses hanya untuk administrator." },
        { status: 403 }
      );
    }

    // 2. Periksa konfigurasi server.
    const scriptUrl = process.env.SLICE_D_APPS_SCRIPT_URL;
    const secret = process.env.SLICE_D_UPLOAD_SECRET;

    if (!scriptUrl || !secret) {
      return NextResponse.json(
        { ok: false, error: "Konfigurasi upload belum lengkap." },
        { status: 500 }
      );
    }

    // 3. Ambil file dari FormData.
    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { ok: false, error: "File tidak ditemukan." },
        { status: 400 }
      );
    }

    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const mimeType = MIME_TYPES[extension];

    if (!mimeType) {
      return NextResponse.json(
        { ok: false, error: "Format file harus XLS, XLSX, JSON, atau GZIP." },
        { status: 400 }
      );
    }

    if (file.size === 0 || file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { ok: false, error: "Ukuran file tidak valid. Maksimal 10 MB." },
        { status: 400 }
      );
    }

    // 4. Ubah file menjadi Base64 untuk Apps Script.
    const buffer = Buffer.from(await file.arrayBuffer());
    const base64Data = buffer.toString("base64");

    // 5. Kirim file ke Apps Script.
    const response = await fetch(scriptUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        secret,
        fileName: file.name,
        mimeType,
        base64Data,
      }),
      cache: "no-store",
    });

    if (!response.ok) {
      return NextResponse.json(
        { ok: false, error: "Layanan Google Drive gagal dihubungi." },
        { status: 502 }
      );
    }

    const result = await response.json();

    if (!result.ok || !result.fileId) {
      return NextResponse.json(
        {
          ok: false,
          error: result.error || "File gagal disimpan ke Google Drive.",
        },
        { status: 502 }
      );
    }

    // 6. Kembalikan ID file kepada halaman SLICE-D.
    return NextResponse.json({
      ok: true,
      fileId: result.fileId,
      fileName: result.fileName,
    });

  } catch {
    return NextResponse.json(
      { ok: false, error: "Terjadi kesalahan saat mengunggah file." },
      { status: 500 }
    );
  }
}
