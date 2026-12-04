import type { OpenAPIObject } from '@nestjs/swagger';

type Paths = OpenAPIObject['paths'];

/**
 * The tus routes, written by hand: @tus/server answers them inside one catch-all handler
 * (HarmonizerUploadsController.tus), so the generator cannot see their headers or responses.
 * Keep in step with harmonizer-uploads.service.ts and the README's Upload section.
 */
export function tusPaths(errorSchema: string): Paths {
  const error = {
    description: 'Error, with the usual body.',
    content: { 'application/json': { schema: { $ref: `#/components/schemas/${errorSchema}` } } },
  };
  const tusResumable = {
    name: 'Tus-Resumable',
    in: 'header' as const,
    required: true,
    schema: { type: 'string' as const, enum: ['1.0.0'] },
  };
  const id = {
    name: 'id',
    in: 'path' as const,
    required: true,
    description: 'The import id: the last part of the `Location` the POST answered.',
    schema: { type: 'string' as const, format: 'uuid' },
  };
  const offset = (description: string) => ({
    description,
    schema: { type: 'integer' as const, minimum: 0 },
  });
  const tags = ['harmonizer uploads (tus)'];
  const security = [{ session: [] }];

  return {
    '/harmonizer/uploads': {
      post: {
        tags,
        security,
        operationId: 'tusCreateUpload',
        summary: 'Start a resumable upload of an edition (tus 1.0)',
        description:
          'Checks the fields, permissions, size and names before any byte is sent, with the ' +
          'same codes as `POST /harmonizer/upload`. Errors that need the file content are ' +
          'reported later by `GET /harmonizer/imports/{importId}`. See README.md, Upload.',
        parameters: [
          tusResumable,
          {
            name: 'Upload-Length',
            in: 'header',
            required: true,
            description: 'File size in bytes. Deferred length is not supported (`400 upload_length_required`).',
            schema: { type: 'integer', minimum: 0 },
          },
          {
            name: 'Upload-Metadata',
            in: 'header',
            required: true,
            description:
              'Comma-separated `key base64(value)` pairs. Keys: `filename` (required), ' +
              '`editionName` (the edition name: `name` in the one-request upload), `year`, ' +
              '`surveyId`, `newSurvey`, `organizationId`, `encoding`, `design`, `unit`. ' +
              'Same rules as the fields of `POST /harmonizer/upload`.',
            schema: { type: 'string' },
          },
        ],
        responses: {
          '201': {
            description: 'Upload created. Send the bytes with PATCH to `Location`.',
            headers: {
              Location: {
                description: '`/harmonizer/uploads/<importId>`.',
                schema: { type: 'string' },
              },
            },
          },
          '413': error,
          default: error,
        },
      },
    },
    '/harmonizer/uploads/{id}': {
      head: {
        tags,
        security,
        operationId: 'tusGetOffset',
        summary: 'How many bytes the server has, to resume an upload',
        parameters: [tusResumable, id],
        responses: {
          '200': {
            description: 'The upload exists.',
            headers: {
              'Upload-Offset': offset('Bytes received so far.'),
              'Upload-Length': offset('Total size declared at creation.'),
            },
          },
          '404': { description: 'No upload with this id for this user (`upload_not_found`). HEAD has no body.' },
        },
      },
      patch: {
        tags,
        security,
        operationId: 'tusAppendChunk',
        summary: 'Send the next chunk of bytes',
        description:
          'After the last byte the import is queued. Answers `409 upload_finished` once the ' +
          'upload is complete.',
        parameters: [
          tusResumable,
          id,
          {
            name: 'Upload-Offset',
            in: 'header',
            required: true,
            description: 'Where this chunk starts: the `Upload-Offset` of the last HEAD or PATCH.',
            schema: { type: 'integer', minimum: 0 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/offset+octet-stream': { schema: { type: 'string', format: 'binary' } },
          },
        },
        responses: {
          '204': {
            description: 'Chunk stored.',
            headers: { 'Upload-Offset': offset('Bytes received so far, including this chunk.') },
          },
          default: error,
        },
      },
      delete: {
        tags,
        security,
        operationId: 'tusCancelUpload',
        summary: 'Cancel an unfinished upload',
        description:
          'The import fails with `upload_cancelled`. Answers `409 upload_finished` once the ' +
          'upload is complete.',
        parameters: [tusResumable, id],
        responses: {
          '204': { description: 'Cancelled.' },
          default: error,
        },
      },
    },
  };
}
