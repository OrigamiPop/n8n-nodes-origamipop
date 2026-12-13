// ✦ OrigamiPop: imagined by a human, built by AI.
// Builds a multipart/form-data body by hand (n8n Cloud allows no runtime dependencies such as form-data).

import { randomBytes } from 'crypto';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export const ALLOWED_EXTENSIONS = ['pdf', 'csv', 'xlsx', 'xlsm'] as const;
export type AllowedExtension = (typeof ALLOWED_EXTENSIONS)[number];

const CONTENT_TYPES: Record<AllowedExtension, string> = {
	pdf: 'application/pdf',
	csv: 'text/csv',
	xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
};

const MIME_TO_EXTENSION: Record<string, AllowedExtension> = {
	'application/pdf': 'pdf',
	'text/csv': 'csv',
	'application/csv': 'csv',
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
	'application/vnd.ms-excel.sheet.macroenabled.12': 'xlsm',
};

function isAllowedExtension(value: string): value is AllowedExtension {
	return (ALLOWED_EXTENSIONS as readonly string[]).includes(value);
}

/** The lower-case extension of a file name, or '' when it has none. */
export function extensionOf(fileName: string): string {
	const dot = fileName.lastIndexOf('.');
	if (dot <= 0 || dot === fileName.length - 1) return '';
	return fileName.slice(dot + 1).toLowerCase();
}

/**
 * Makes a file name safe for a Content-Disposition header: no path, no quotes, no CR/LF or other control
 * characters, only plain ASCII letters, digits, dot, dash, underscore and space, at most 120 characters.
 */
export function sanitizeFileName(name: string | undefined | null): string {
	let base = String(name ?? '');
	base = base.split(/[\\/]/).pop() ?? '';
	base = base.replace(/[^A-Za-z0-9._ -]/g, '_');
	base = base.replace(/\s+/g, ' ').trim();
	base = base.replace(/^[.\s]+/, '');
	if (base.length > 120) {
		// A long tail after the last dot is not an extension; just cut the name.
		const ext = extensionOf(base);
		base = ext && ext.length <= 8 ? `${base.slice(0, 120 - ext.length - 1)}.${ext}` : base.slice(0, 120);
	}
	return base || 'document';
}

/**
 * Picks the file type from the file name, then n8n's file extension, then the MIME type.
 * Returns '' when none of them is a type the API reads.
 */
export function detectExtension(
	fileName: string,
	fileExtension?: string,
	mimeType?: string,
): AllowedExtension | '' {
	const fromName = extensionOf(fileName);
	if (isAllowedExtension(fromName)) return fromName;
	const fromBinary = String(fileExtension ?? '')
		.replace(/^\./, '')
		.toLowerCase();
	if (isAllowedExtension(fromBinary)) return fromBinary;
	const fromMime =
		MIME_TO_EXTENSION[
			String(mimeType ?? '')
				.toLowerCase()
				.split(';')[0]
				.trim()
		];
	return fromMime ?? '';
}

/** A sanitized file name that ends with a type the API reads when we know one. */
export function uploadFileName(
	fileName: string | undefined,
	fileExtension?: string,
	mimeType?: string,
): { fileName: string; extension: AllowedExtension | '' } {
	let safe = sanitizeFileName(fileName);
	const extension = detectExtension(safe, fileExtension, mimeType);
	if (extension && extensionOf(safe) !== extension) safe = `${safe}.${extension}`;
	return { fileName: safe, extension };
}

export interface MultipartFile {
	fieldName: string;
	fileName: string;
	data: Buffer;
	contentType?: string;
}

export interface MultipartBody {
	body: Buffer;
	contentType: string;
	boundary: string;
}

const SAFE_FIELD_NAME = /^[A-Za-z0-9_]{1,64}$/;

function assertFieldName(name: string): void {
	if (!SAFE_FIELD_NAME.test(name)) throw new Error(`Invalid multipart field name: ${name}`);
}

function assertFieldValue(value: string): void {
	if (/[\r\n]/.test(value)) throw new Error('Multipart field values must not contain line breaks');
}

function newBoundary(): string {
	return `----OrigamiPopBoundary${randomBytes(16).toString('hex')}`;
}

/**
 * Text fields first, then the file. Ends with the closing boundary and one CRLF (the API allows nothing but a
 * line break after it).
 */
export function buildMultipartBody(
	fields: Record<string, string>,
	file: MultipartFile,
	boundaryFactory: () => string = newBoundary,
): MultipartBody {
	assertFieldName(file.fieldName);
	const fileName = sanitizeFileName(file.fileName);
	const ext = extensionOf(fileName);
	const contentType = isAllowedExtension(ext)
		? CONTENT_TYPES[ext]
		: file.contentType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.contentType)
			? file.contentType
			: 'application/octet-stream';

	let boundary = boundaryFactory();
	// A random 128-bit boundary inside the file is near impossible; check anyway.
	for (
		let tries = 0;
		file.data.includes(boundary) || Object.values(fields).some((v) => v.includes(boundary));
		tries++
	) {
		if (tries >= 5) throw new Error('Could not pick a multipart boundary');
		boundary = boundaryFactory();
	}

	const parts: Buffer[] = [];
	for (const [name, value] of Object.entries(fields)) {
		assertFieldName(name);
		assertFieldValue(value);
		parts.push(
			Buffer.from(
				`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
				'utf8',
			),
		);
	}
	parts.push(
		Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${fileName}"\r\n` +
				`Content-Type: ${contentType}\r\n\r\n`,
			'utf8',
		),
	);
	parts.push(file.data);
	parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));

	return {
		body: Buffer.concat(parts),
		contentType: `multipart/form-data; boundary=${boundary}`,
		boundary,
	};
}
