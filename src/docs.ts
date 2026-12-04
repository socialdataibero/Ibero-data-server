import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

/**
 * Serves the OpenAPI description at /docs (interactive page) and /docs/json.
 * Off unless API_DOCS_ENABLED=true: the page lists every route, so it is opt-in.
 * Schemas come from the @nestjs/swagger compiler plugin (nest-cli.json), which only
 * runs under `nest build` / `nest start`.
 */
export function setupDocs(app: INestApplication): void {
  if (process.env.API_DOCS_ENABLED !== 'true') return;
  const config = new DocumentBuilder()
    .setTitle('Ibero Data API')
    .setDescription('Business rules and error codes: see README.md.')
    .setVersion('1')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document, { jsonDocumentUrl: 'docs/json' });
}
