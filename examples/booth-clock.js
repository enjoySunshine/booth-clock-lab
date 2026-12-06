const loadSource = require('../tests/helpers/load-source.cjs');

function encodePts(pts) {
    const p = Math.floor(pts) & 0x1ffffffff;
    const b = new Uint8Array(5);
    b[0] = (0x2 << 4) | (((p >> 30) & 0x7) << 1) | 1;
    b[1] = (p >> 22) & 0xFF;
    b[2] = (((p >> 15) & 0x7F) << 1) | 1;
    b[3] = (p >> 7) & 0xFF;
    b[4] = ((p & 0x7F) << 1) | 1;
    return b;
}

function encodePcr(base) {
    const data = new Uint8Array(11);
    let x = base;
    data[6] = Math.floor(x / 33554432) & 255;
    x -= data[6] * 33554432;
    data[7] = Math.floor(x / 131072) & 255;
    x -= data[7] * 131072;
    data[8] = Math.floor(x / 512) & 255;
    x -= data[8] * 512;
    data[9] = Math.floor(x / 2) & 255;
    x -= data[9] * 2;
    data[10] = (x & 1) ? 0x80 : 0;
    return data;
}

function readTfdt(buf) {
    const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const s = Buffer.from(u).toString('latin1');
    const i = s.indexOf('tfdt');
    const view = new DataView(u.buffer, u.byteOffset, u.byteLength);
    const version = u[i + 4];
    if (version === 1) {
        return view.getUint32(i + 8) * 4294967296 + view.getUint32(i + 12);
    }
    return view.getUint32(i + 8);
}

const TSDemuxer = loadSource()('demux/ts-demuxer.ts').default;
const MP4 = loadSource()('remux/mp4-generator.js').default;

function demuxer() {
    return new TSDemuxer({ ts_packet_size: 188, sync_offset: 0 }, {});
}

const before = 8589844592;
const plain = demuxer();
console.log('plain', plain.getTimestamp(encodePts(0), 0));
console.log('plain', plain.getTimestamp(encodePts(90000), 0));

const wrap = demuxer();
const b = wrap.getTimestamp(encodePts(before), 0);
const a = wrap.getTimestamp(encodePts(90000), 0);
const n = wrap.getTimestamp(encodePts(180000), 0);
console.log('before', b);
console.log('after', a);
console.log('next', n);
console.log('ms-before', Math.floor(b / 90));
console.log('ms-after', Math.floor(a / 90));
console.log('ms-next', Math.floor(n / 90));

const track = {
    id: 1,
    sequenceNumber: 1,
    samples: [{
        dts: 0,
        cts: 0,
        duration: 1000,
        size: 4,
        units: [new Uint8Array([1, 2, 3, 4])],
        flags: { isLeading: 0, dependsOn: 2, isDependedOn: 0, hasRedundancy: 0, isNonSync: 0 }
    }]
};
console.log('fragment', readTfdt(MP4.moof(track, 8590024592)));
console.log('fragment-short', readTfdt(MP4.moof(track, 1000)));

const clocked = demuxer();
clocked.getPcrBase(encodePcr(before));
console.log('with-clock', clocked.getTimestamp(encodePts(90000), 0));
