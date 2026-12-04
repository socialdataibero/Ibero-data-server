import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildDocument, DOWNLOAD, PUBLISH, securityOf, SESSION } from './docs.js';
import { DownloadTokenGuard } from './modules/handoff/download-token.guard.js';
import { PublishTokenGuard } from './modules/handoff/publish-token.guard.js';
import { JwtAuthGuard } from './shared/guards/jwt-auth.guard.js';
import { SysadminGuard } from './shared/guards/sysadmin.guard.js';

@Controller('session')
@UseGuards(JwtAuthGuard, SysadminGuard)
class SessionController {
  @Get()
  list() {}
}

@Controller('download')
@UseGuards(DownloadTokenGuard)
class DownloadController {
  @Get()
  file() {}
}

@Controller('publish')
@UseGuards(PublishTokenGuard)
class PublishController {
  @Post()
  save() {}
}

@Controller('mixed')
class MixedController {
  @Get()
  open() {}

  @Post()
  @UseGuards(JwtAuthGuard)
  guarded() {}
}

async function document() {
  const allow = { canActivate: () => true };
  const moduleRef = await Test.createTestingModule({
    controllers: [SessionController, DownloadController, PublishController, MixedController],
  })
    .overrideGuard(JwtAuthGuard)
    .useValue(allow)
    .overrideGuard(DownloadTokenGuard)
    .useValue(allow)
    .overrideGuard(PublishTokenGuard)
    .useValue(allow)
    .overrideGuard(SysadminGuard)
    .useValue(allow)
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  try {
    return buildDocument(app);
  } finally {
    await app.close();
  }
}

describe('securityOf', () => {
  it('maps each token guard to its scheme and ignores the others', () => {
    expect(securityOf([JwtAuthGuard, SysadminGuard])).toEqual([SESSION]);
    expect(securityOf([DownloadTokenGuard])).toEqual([DOWNLOAD, SESSION]);
    expect(securityOf([PublishTokenGuard])).toEqual([PUBLISH]);
    expect(securityOf([SysadminGuard])).toEqual([]);
    expect(securityOf([])).toEqual([]);
  });
});

describe('buildDocument', () => {
  it('declares each route security from its guards, at class or method level', async () => {
    const { paths } = await document();
    expect(paths['/session'].get?.security).toEqual([{ [SESSION]: [] }]);
    expect(paths['/download'].get?.security).toEqual([{ [DOWNLOAD]: [] }, { [SESSION]: [] }]);
    expect(paths['/publish'].post?.security).toEqual([{ [PUBLISH]: [] }]);
    expect(paths['/mixed'].get?.security).toBeUndefined();
    expect(paths['/mixed'].post?.security).toEqual([{ [SESSION]: [] }]);
  });

  it('gives every route the shared error response', async () => {
    const { paths, components } = await document();
    for (const op of [paths['/session'].get, paths['/mixed'].get, paths['/publish'].post]) {
      expect(op?.responses.default).toMatchObject({
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      });
    }
    expect(components?.schemas).toHaveProperty('ErrorResponse');
    expect(Object.keys(components?.securitySchemes ?? {})).toEqual([SESSION, DOWNLOAD, PUBLISH]);
  });

  it('describes the tus routes by hand', async () => {
    const { paths } = await document();
    expect(Object.keys(paths['/harmonizer/uploads'])).toEqual(['post']);
    expect(Object.keys(paths['/harmonizer/uploads/{id}'])).toEqual(['head', 'patch', 'delete']);
  });
});
