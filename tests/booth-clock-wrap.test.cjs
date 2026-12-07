const assert = require('node:assert/strict');
const test = require('node:test');
const loadSource = require('./helpers/load-source.cjs');
const { readMoof } = require('./helpers/mp4.cjs');

const load = loadSource();

// The overnight booth filler is an MPEG-TS loop whose adaptation fields carry
// no PCR. Its 90 kHz PTS/DTS counter is 33 bits and wraps every
// 2^33 = 8589934592 ticks (one circle). The paper timeline for three consecutive
// frames on the same demuxer is:
//   frame 1: 8589844592 (one second before the circle)
//   frame 2: 8590024592 (one second after the circle; raw field reads 90000)
//   frame 3: 8590114592 (two seconds after; raw field reads 180000)
const CIRCLE = 0x200000000; // 8589934592, the 33-bit 90 kHz wrap circle
const BEFORE = CIRCLE - 90000; // 8589844592
const AFTER = CIRCLE + 90000;  // 8590024592
const NEXT = CIRCLE + 180000;  // 8590114592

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

function encodePcrBase(base) {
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

function createDemuxer() {
    const TSDemuxer = load('demux/ts-demuxer.ts').default;
    return new TSDemuxer({ ts_packet_size: 188, sync_offset: 0 }, {});
}

function sampleTrack(dts) {
    return {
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
}

// Walks top-level/nested boxes and returns the tfdt version byte and the trun
// data_offset field for the given moof.
function inspectMoof(moof) {
    const view = new DataView(moof.buffer, moof.byteOffset, moof.byteLength);
    const found = { tfdtVersion: undefined, trunDataOffset: undefined };
    (function readBoxes(offset, end) {
        while (offset + 8 <= end) {
            const size = view.getUint32(offset);
            const type = String.fromCharCode(...new Uint8Array(moof.buffer, moof.byteOffset + offset + 4, 4));
            if (size < 8 || offset + size > end) break;
            if (type === 'moof' || type === 'traf') {
                readBoxes(offset + 8, offset + size);
            } else if (type === 'tfdt') {
                found.tfdtVersion = new Uint8Array(moof.buffer, moof.byteOffset + offset + 8, 1)[0];
            } else if (type === 'trun') {
                // trun payload: version/flags (4), sample_count (4), data_offset (4)
                found.trunDataOffset = view.getUint32(offset + 16);
            }
            offset += size;
        }
    })(0, moof.byteLength);
    return found;
}

test('PCR-free TS continues consecutive frames across the 2^33 PTS wrap', () => {
    const demuxer = createDemuxer();

    const before = demuxer.getTimestamp(encodePts(BEFORE), 0);
    const after = demuxer.getTimestamp(encodePts(90000), 0);
    const next = demuxer.getTimestamp(encodePts(180000), 0);

    assert.equal(before, 8589844592);
    assert.equal(after, 8590024592);
    assert.equal(next, 8590114592);

    // Millisecond sampling is floor(ticks / 90), never written into the fragment.
    assert.equal(Math.floor(before / 90), 95442717);
    assert.equal(Math.floor(after / 90), 95444717);
    assert.equal(Math.floor(next / 90), 95445717);
});

test('a fresh demuxer on the short clip keeps 0 and 90000 without wrap', () => {
    const demuxer = createDemuxer();

    assert.equal(demuxer.getTimestamp(encodePts(0), 0), 0);
    assert.equal(demuxer.getTimestamp(encodePts(90000), 0), 90000);
});

test('the PCR-anchored reading keeps its existing wrap behaviour', () => {
    const demuxer = createDemuxer();
    demuxer.getPcrBase(encodePcrBase(BEFORE));

    assert.equal(demuxer.getTimestamp(encodePts(90000), 0), 8590024592);
});

test('PTS and DTS of one PES stay on the continued timeline across the wrap', () => {
    const demuxer = createDemuxer();
    // DTS runs 3600 ticks (40 ms) behind PTS, as in a reordered video stream.
    const frames = [
        { pts: BEFORE, dts: BEFORE - 3600 },
        { pts: AFTER, dts: AFTER - 3600 },
        { pts: NEXT, dts: NEXT - 3600 }
    ];

    for (const frame of frames) {
        const pts = demuxer.getTimestamp(encodePts(frame.pts), 0);
        const dts = demuxer.getTimestamp(encodePts(frame.dts), 0);
        assert.equal(pts, frame.pts);
        assert.equal(dts, frame.dts);
    }
});

test('fMP4 tfdt preserves the full wrapped decode time as version 1 uint64', () => {
    const MP4 = load('remux/mp4-generator.js').default;

    const wrapped = MP4.moof(sampleTrack(), AFTER);
    const wrappedRead = readMoof(wrapped.buffer);
    const wrappedInfo = inspectMoof(wrapped);

    assert.equal(wrappedInfo.tfdtVersion, 1);
    assert.equal(wrappedRead.decodeTime, 8590024592);

    // The version 1 tfdt is 4 bytes longer; the trun data_offset must still land
    // exactly on the first sample byte of the following mdat box.
    const sampleBytes = new Uint8Array([1, 2, 3, 4]);
    const mdat = MP4.mdat(sampleBytes);
    const segment = new Uint8Array(wrapped.byteLength + mdat.byteLength);
    segment.set(wrapped, 0);
    segment.set(mdat, wrapped.byteLength);

    assert.equal(wrappedInfo.trunDataOffset, wrapped.byteLength + 8);
    assert.deepEqual(
        Array.from(segment.subarray(wrappedInfo.trunDataOffset, wrappedInfo.trunDataOffset + 4)),
        [1, 2, 3, 4]
    );
});

test('fMP4 tfdt keeps version 0 uint32 for short fragment decode times', () => {
    const MP4 = load('remux/mp4-generator.js').default;

    const short = MP4.moof(sampleTrack(), 1000);
    const shortRead = readMoof(short.buffer);
    const shortInfo = inspectMoof(short);

    assert.equal(shortInfo.tfdtVersion, 0);
    assert.equal(shortRead.decodeTime, 1000);
});
