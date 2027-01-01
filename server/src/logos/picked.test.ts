// Pictures the user picks for an asset, an account or a source. All pictures here are made on the spot.
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import type { LogosResponse } from '@wealthview/shared';
import { LOGO_MAX_BYTES } from '@wealthview/shared';
import { listAccounts } from '../db/repo/accounts';
import { seedDemo } from '../demo/seed';
import { demoSources } from '../demo/story';
import { createTestServer } from '../testServer';

type Server = Awaited<ReturnType<typeof createTestServer>>;
let server: Server;
beforeAll(async () => {
  server = await createTestServer();
  await seedDemo(server.db);
});
const color = { r: 200, g: 30, b: 30 };
const picture = (width: number, height: number, alpha = 1) => sharp({ create: { width, height, channels: 4, background: { ...color, alpha } } });
const pick = async (target: string, data: Buffer) => {
  const answer = await server.inject({ method: 'POST', url: '/api/logos/picked', payload: { target, data: data.toString('base64') } });
  return { status: answer.statusCode, logos: (answer.json() as LogosResponse).logos, message: (answer.json() as { message?: string }).message };
};
const load = async (address: string) => (await server.inject({ url: address })).rawPayload;

/** 160 x 96, yellow on the left and blue on the right, made with heif-enc. */
const HEIC = 'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAVZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAF6AAEAAAAAAAAAQQAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGh2YzEAAAAA1mlwcnAAAAC3aXBjbwAAAHhodmNDAQNwAAAAAAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQGEAAQArQgEBA3AAAAMAkAAAAwAAAwAeoBQgYWW6kkprm4CGgwIAAAMAMgAAAwACEGIAAQAHRAHBcrBiQAAAABNjb2xybmNseAABAA0ABoAAAAAUaXNwZQAAAAAAAACgAAAAYAAAABBwaXhpAAAAAAMICAgAAAAXaXBtYQAAAAAAAAABAAEEgQIDBAAAAEltZGF0AAAAPSgBr1RsIPkOkl8X8xB//8t/pDwLcxsSSHfXj//bb1X5FxP9Cm8y3LRyNihEwsdVyEzHhizFlIyzqIygToA=';

describe('a picture the user picks', () => {
  it('goes before the logo of a coin, square, in two sizes, with nothing left of the file', async () => {
    const photo = await picture(900, 600).withExif({ IFD0: { Copyright: 'Anna Muster' }, IFD3: { GPSLatitude: '47/1' } }).jpeg().toBuffer();
    expect(photo.includes('Anna Muster')).toBe(true);
    const { status, logos } = await pick('asset:BTC', photo);
    expect(status).toBe(200);
    const address = logos['PICKED:BTC']!;
    expect(address).toMatch(/^\/api\/logos\/picked\/asset%3ABTC\?v=\d+$/);
    for (const [size, edge] of [['64', 64], ['128', 128]] as const) {
      const bytes = await load(`${address}&size=${size}`);
      expect(bytes.includes('Anna Muster')).toBe(false);
      expect(await sharp(bytes).metadata()).toMatchObject({ format: 'webp', width: edge, height: edge });
    }
    const again = await pick('asset:BTC', await picture(50, 50).png().toBuffer());
    expect(again.logos['PICKED:BTC']).not.toBe(address);
  });

  it('keeps all of a picture with a see-through background, and cuts a photo around its middle', async () => {
    const wide = await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: await picture(200, 60).png().toBuffer(), top: 20, left: 0 }]).png().toBuffer();
    const at = async (address: string, x: number, y: number) => [...(await sharp(await load(`${address}&size=128`)).ensureAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())];
    const kept = (await pick('asset:ETH', wide)).logos['PICKED:ETH']!;
    expect((await at(kept, 64, 4))[3]).toBe(0);
    expect((await at(kept, 3, 64))[3]).toBeGreaterThan(250);
    const cut = (await pick('asset:ETH', await picture(200, 100).jpeg().toBuffer())).logos['PICKED:ETH']!;
    expect((await at(cut, 64, 2))[3]).toBe(255);
  });

  it('of a source shows on its accounts, one of an account goes before it, and a reset brings the earlier one back', async () => {
    const source = demoSources.kraken.id;
    const account = listAccounts(server.db, source)[0]!.id;
    const png = await picture(80, 80).png().toBuffer();
    const of = (logos: Record<string, string>) => logos[`ACCOUNT:${account.toUpperCase()}`]?.split('?')[0];
    const one = (await pick(`source:${source}`, png)).logos;
    expect([one[`SOURCE:${source.toUpperCase()}`]?.split('?')[0], of(one)]).toEqual([`/api/logos/picked/source%3A${source}`, `/api/logos/picked/source%3A${source}`]);
    expect(of((await pick(`account:${account}`, png)).logos)).toBe(`/api/logos/picked/account%3A${account}`);
    const drop = async (target: string) => ((await server.inject({ method: 'DELETE', url: `/api/logos/picked/${encodeURIComponent(target)}`, payload: {} })).json() as LogosResponse).logos;
    expect(of(await drop(`account:${account}`))).toBe(`/api/logos/picked/source%3A${source}`);
    expect(of(await drop(`source:${source}`))).toBeUndefined();
    expect((await server.inject({ url: `/api/logos/picked/source%3A${source}` })).statusCode).toBe(404);
  });

  it('may be a photo of an iPhone (HEIC)', async () => {
    const { status, logos } = await pick('asset:ADA', Buffer.from(HEIC, 'base64'));
    expect(status).toBe(200);
    const { data } = await sharp(await load(`${logos['PICKED:ADA']!}&size=64`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const [left, right] = [[...data.subarray(0, 3)], [...data.subarray(63 * 3, 64 * 3)]] as [number[], number[]];
    expect(left[0]! > left[2]! && right[2]! > right[0]!).toBe(true);
  });

  it('goes with the source it belongs to', async () => {
    const own = await createTestServer();
    await seedDemo(own.db);
    const [source, account] = [demoSources.revolutx.id, listAccounts(own.db, demoSources.revolutx.id)[0]!.id];
    const data = (await picture(20, 20).png().toBuffer()).toString('base64');
    for (const target of [`source:${source}`, `account:${account}`, 'asset:BTC']) expect((await own.inject({ method: 'POST', url: '/api/logos/picked', payload: { target, data } })).statusCode).toBe(200);
    expect((await own.inject({ method: 'DELETE', url: `/api/sources/${source}`, payload: {} })).statusCode).toBe(200);
    expect(own.db.prepare('SELECT target FROM picked_logo').all()).toEqual([{ target: 'asset:BTC' }]);
  });

  it('is refused in plain words when it is none, whatever its name says, and nothing changes', async () => {
    const png = await picture(40, 40).png().toBuffer();
    const bomb = Buffer.from(png);
    bomb.writeUInt32BE(100_000, 16);
    bomb.writeUInt32BE(100_000, 20);
    const cases: [string, Buffer][] = [
      ['text', Buffer.from('not a picture')],
      ['nothing', Buffer.alloc(0)],
      ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ['cut off', png.subarray(0, 40)],
      ['says it is huge', bomb],
      ['a HEIC with nothing in it', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(200)])],
    ];
    for (const [name, data] of cases) expect(await pick('asset:SOL', data), name).toMatchObject({ status: 400, message: 'This image can\'t be read. Use a PNG, JPG, WebP or HEIC file' });
    expect((await pick('asset:SOL', Buffer.alloc(LOGO_MAX_BYTES + 1, 1))).message).toBe('The image is larger than 5 MB');
    for (const target of ['asset:NOTHING', 'setting:x', '', 'asset']) expect((await pick(target, png)).status, target).toBe(404);
    const { logos } = (await server.inject({ url: '/api/logos' })).json() as LogosResponse;
    expect(logos['PICKED:SOL']).toBeUndefined();
  });
});
