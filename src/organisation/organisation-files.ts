import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { uploadToDisk } from '@nestjs/storage';
import { FILES_DISK } from '../storage/storage.options.js';
import type { AuthUser } from '../users/user.types.js';

/** A logo is small: it prints on invoices and shows in the app. */
export const MAX_LOGO_BYTES = 512 * 1024;

export const SVG = 'image/svg+xml';

/**
 * PNG, JPEG, WebP or SVG. An SVG is checked for scripts once stored
 * (`svgProblem`); the app only shows it in <img>, where scripts never run,
 * and its links download rather than display.
 */
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', SVG];

/** Streams the logo into the company's own folder at a random key. */
export const logoStorage = uploadToDisk({
  disk: FILES_DISK,
  contentTypes: LOGO_TYPES,
  // Images are recognised by their bytes; an SVG is text that opens an <svg> element.
  detectContentType: (bytes, file) =>
    /\.svg$/i.test(file.originalname) && !bytes.includes(0) && /<svg[\s/>]/i.test(bytes.toString('utf8'))
      ? SVG
      : undefined,
  contentTypeSampleBytes: 64 * 1024,
  key: (file, req: { user?: AuthUser }) => {
    const user = req.user;
    if (!user) throw new UnauthorizedException();
    const ext = file.extension || (file.contentType === SVG ? '.svg' : '');
    return `tenants/${user.tenantId}/organisation/logo-${randomUUID()}${ext}`;
  },
});

/** Seals and signatures (§4a): the same image rules and size as the logo. */
export const MAX_ORGANISATION_IMAGE_BYTES = MAX_LOGO_BYTES;
/** How many seals, and how many signatures, a company keeps in use. */
export const MAX_ORGANISATION_IMAGES_PER_KIND = 10;

/** Streams a seal or signature into the company's own folder at a random key. */
export const organisationImageStorage = uploadToDisk({
  disk: FILES_DISK,
  contentTypes: LOGO_TYPES,
  detectContentType: (bytes, file) =>
    /\.svg$/i.test(file.originalname) && !bytes.includes(0) && /<svg[\s/>]/i.test(bytes.toString('utf8'))
      ? SVG
      : undefined,
  contentTypeSampleBytes: 64 * 1024,
  key: (file, req: { user?: AuthUser }) => {
    const user = req.user;
    if (!user) throw new UnauthorizedException();
    const ext = file.extension || (file.contentType === SVG ? '.svg' : '');
    return `tenants/${user.tenantId}/organisation/image-${randomUUID()}${ext}`;
  },
});
