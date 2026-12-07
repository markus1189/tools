// Run: nix shell nixpkgs#nodejs --command node --test schiffe-versenken.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('./schiffe-versenken.html', import.meta.url), 'utf8');

// The core must load where there is no navigator or document; touching either at load time fails.
function loadCore() {
    const match = html.match(/<script id="sv-core">([\s\S]*?)<\/script>/);
    assert.ok(match, 'script #sv-core not found');
    const touched = [];
    const context = {};
    for (const name of ['navigator', 'document', 'window', 'localStorage']) {
        Object.defineProperty(context, name, { get() { touched.push(name); return undefined; }, configurable: true });
    }
    vm.createContext(context);
    vm.runInContext(match[1], context, { filename: 'sv-core' });
    assert.deepEqual(touched, [], 'core touched browser globals at load time');
    return context.SVCore;
}

const C = loadCore();
const plain = value => JSON.parse(JSON.stringify(value));

function rng32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Two phones and the wire between them. Messages queue per direction, so a test decides when each side
// hears the other; cut() loses everything in flight, as a dropped connection does.
class Table {
    constructor(seed) {
        this.rng = rng32(seed);
        let clock = 0;
        this.env = { rng: this.rng, now: () => (clock += 1000) };
        this.P = [C.create('TEST', 'host', 'host-id', this.env), C.create('TEST', 'join', 'join-id', this.env)];
        this.q = [[], []];
        this.fx = [[], []];
        this.up = false;
        this.connect();
    }
    out(from, r) {
        this.fx[from].push(...r.fx.map(f => f.t));
        if (this.up) this.q[1 - from].push(...plain(r.send));
        return r;
    }
    do(i, action) { return this.out(i, action(this.P[i])); }
    connect() {
        this.up = true;
        this.q[0].length = this.q[1].length = 0;
        const hellos = this.P.map(S => plain(C.hello(S)));
        assert.ok(hellos.every(C.helloOk));
        this.out(0, C.onHello(this.P[0], hellos[1], this.env));
        this.out(1, C.onHello(this.P[1], hellos[0], this.env));
    }
    cut() {
        this.up = false;
        this.q[0].length = this.q[1].length = 0;
    }
    // Delivers the next message to phone `to`; with `twice` it arrives again and must change nothing.
    step(to, twice = false) {
        const m = this.q[to].shift();
        const r = this.out(to, C.onMessage(this.P[to], m, this.env));
        if (twice) {
            const before = JSON.stringify(this.P[to]);
            const again = C.onMessage(this.P[to], m, this.env);
            assert.equal(JSON.stringify(this.P[to]), before, `duplicate ${m.t} changed state`);
            const effects = again.fx.map(f => f.t).filter(t => t !== 'aim' && t !== 'left');
            assert.equal(effects.join(), '', `duplicate ${m.t} emitted effects`);
            if (this.up) this.q[1 - to].push(...plain(again.send));
        }
        return r;
    }
    drain() {
        for (let guard = 0; this.q[0].length || this.q[1].length; guard++) {
            assert.ok(guard < 10000, 'messages never settle');
            const both = this.q[0].length && this.q[1].length;
            this.step(both ? (this.rng() < 0.5 ? 0 : 1) : this.q[0].length ? 0 : 1);
        }
    }
}

const ready = t => S => C.ready(S, null, null, t.env);
function begin(t) {
    t.do(0, ready(t));
    t.do(1, ready(t));
    t.drain();
    assert.equal(t.P[0].phase, 'battle');
    assert.equal(t.P[1].phase, 'battle');
}
const shooter = t => t.P.findIndex(S => S.turn === 'me');
function targets(t, i, wantShip) {
    const me = t.P[i], foe = t.P[1 - i], n = C.MODES[me.mode].n, list = [];
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const k = C.key(x, y);
            if (!me.out[k] && !me.auto[k] && !!C.shipAt(foe.ships, x, y) === wantShip) list.push({ x, y });
        }
    }
    return list;
}
function shoot(t, i, cell) {
    t.do(i, S => C.fire(S, cell.x, cell.y));
    t.drain();
}
// Phone w only ever hits, the other only ever misses. Stops with w about to shoot once `leave` ship cells remain.
function playOut(t, w, leave = 0) {
    for (let guard = 0; t.P[0].phase === 'battle'; guard++) {
        assert.ok(guard < 500, 'game never ends');
        const i = shooter(t);
        const open = targets(t, i, i === w);
        if (i === w && open.length === leave) return;
        shoot(t, i, open[0]);
    }
}

// What must hold once nothing is in flight any more.
function settled(t, context = '') {
    const [A, B] = t.P;
    const at = `${context} host=${JSON.stringify(A)} join=${JSON.stringify(B)}`;
    assert.equal(A.g, B.g, 'round ' + at);
    assert.equal(A.phase, B.phase, 'phase ' + at);
    assert.equal(A.mode, B.mode, 'mode ' + at);
    assert.equal(A.score.me, B.score.opp, 'score ' + at);
    assert.equal(A.score.opp, B.score.me, 'score ' + at);
    if (A.phase === 'place') {
        assert.equal(A.oppReady, B.meReady, 'ready ' + at);
        assert.equal(B.oppReady, A.meReady, 'ready ' + at);
        return;
    }
    assert.equal(A.first, B.first, 'opening move ' + at);
    if (A.phase === 'battle') {
        assert.ok(!A.pending && !B.pending, 'pending ' + at);
        assert.deepEqual([A.turn, B.turn].sort(), ['me', 'opp'], 'turn ' + at);
        for (const [me, foe] of [[A, B], [B, A]]) {
            assert.deepEqual(Object.keys(me.out).sort(), Object.keys(foe.inc).sort(), 'shots ' + at);
            for (const k in me.out) {
                const [x, y] = k.split(',').map(Number);
                assert.equal(me.out[k] === 'hit', !!C.shipAt(foe.ships, x, y), 'answer ' + at);
            }
        }
    } else {
        assert.deepEqual([A.winner, B.winner].sort(), ['me', 'opp'], 'winner ' + at);
    }
}

test('random fleets are legal on both boards', () => {
    const rng = rng32(7);
    for (const mode of ['quick', 'classic']) {
        for (let i = 0; i < 200; i++) assert.ok(C.validFleet(C.randomFleet(mode, rng), mode));
    }
    assert.equal(C.MODES.classic.fleet.reduce((a, b) => a + b), 30);
});

test('ships may not touch, corners included', () => {
    const a = { x: 2, y: 2, len: 3, h: true };
    assert.ok(!C.fits({ x: 5, y: 3, len: 2, h: false }, [a], 8, -1), 'corner');
    assert.ok(!C.fits({ x: 2, y: 3, len: 2, h: true }, [a], 8, -1), 'side');
    assert.ok(C.fits({ x: 6, y: 3, len: 2, h: false }, [a], 8, -1), 'one cell apart');
    assert.ok(!C.fits({ x: 6, y: 0, len: 3, h: true }, [], 8, -1), 'off the board');
});

test('a turned ship keeps its length, fits, and stays as close as it can', () => {
    const rng = rng32(11);
    for (let i = 0; i < 300; i++) {
        const ships = plain(C.randomFleet('classic', rng));
        ships.forEach((s, j) => {
            const r = C.rotated(ships, j, 10);
            if (!r) return;
            assert.equal(r.len, s.len);
            assert.equal(r.h, !s.h);
            assert.ok(C.fits(r, ships, 10, j));
            assert.ok(C.cells(r).some(c => C.cells(s).some(d => c.x === d.x && c.y === d.y)), 'shares a cell with where it was');
        });
    }
    const boxed = [{ x: 0, y: 0, len: 4, h: true }, { x: 0, y: 2, len: 4, h: true }];
    assert.equal(C.rotated(boxed, 0, 4), null);
});

test('a hello of another protocol version is refused', () => {
    const S = C.create('TEST', 'host', 'host-id', { rng: rng32(1), now: () => 0 });
    assert.ok(C.helloOk(plain(C.hello(S))));
    assert.ok(!C.helloOk({ ...plain(C.hello(S)), v: C.VERSION + 1 }));
    assert.ok(!C.helloOk({ t: 'ready', g: 1 }));
});

test('a hit keeps the turn, a miss passes it, the last sinking ends the round', () => {
    const t = new Table(1);
    begin(t);
    settled(t);
    const s = shooter(t);
    assert.equal(s, t.P[0].first === 'host' ? 0 : 1, 'the agreed side opens');
    shoot(t, s, targets(t, s, true)[0]);
    assert.equal(shooter(t), s, 'hit keeps the turn');
    shoot(t, s, targets(t, s, false)[0]);
    assert.equal(shooter(t), 1 - s, 'miss passes the turn');
    settled(t);

    playOut(t, s);
    settled(t);
    const [win, lose] = [t.P[s], t.P[1 - s]];
    assert.equal(win.winner, 'me');
    assert.equal(win.how, 'sunk');
    assert.deepEqual(plain(win.score), { me: 1, opp: 0 });
    assert.equal(win.oppSunk.length, C.MODES.quick.fleet.length);
    assert.deepEqual(plain(win.oppShips), plain(lose.ships), 'loser reveals');
    assert.deepEqual(plain(lose.oppShips), plain(win.ships), 'winner reveals what was left');
    assert.equal(C.verify(win), true);
    assert.equal(C.verify(lose), true);
    assert.equal(t.fx[s].filter(f => f === 'over').length, 1);
    assert.equal(t.fx[1 - s].filter(f => f === 'over').length, 1);
});

test('the water around a sunk ship is marked and cannot be shot', () => {
    const t = new Table(2);
    begin(t);
    const s = shooter(t), me = t.P[s], ship = plain(t.P[1 - s].ships[0]);
    for (const c of C.cells(ship)) shoot(t, s, c);
    assert.deepEqual(plain(me.oppSunk), [ship]);
    const ring = Object.keys(me.auto);
    assert.ok(ring.length >= 3);
    for (const k of ring) {
        const [x, y] = k.split(',').map(Number);
        assert.equal(C.shipAt(t.P[1 - s].ships, x, y), null, 'ring is water');
        assert.equal(C.fire(me, x, y).send.length, 0, 'ring cannot be shot');
    }
    assert.equal(shooter(t), s, 'sinking keeps the turn');
});

test('a revealed fleet that contradicts the answers given fails verification', () => {
    const t = new Table(4);
    begin(t);
    const s = shooter(t);
    playOut(t, s, 3);
    t.do(1 - s, S => C.surrender(S, t.env));
    t.drain();
    settled(t);
    const win = t.P[s];
    assert.equal(win.how, 'surrender');
    assert.equal(C.verify(win), true);
    const afloat = plain(win.oppShips).find(o => !win.oppSunk.some(k => k.x === o.x && k.y === o.y));
    const lied = plain(win);
    lied.out[C.key(afloat.x, afloat.y)] = 'miss';
    assert.equal(C.verify(lied), false, 'a ship sits where a miss was answered');
    const short = plain(win);
    short.oppShips.pop();
    assert.equal(C.verify(short), false, 'a ship is missing from the reveal');
});

test('a shot whose answer was lost is answered again after the reconnect, once', () => {
    const t = new Table(5);
    begin(t);
    const s = shooter(t), cell = targets(t, s, true)[0];
    t.do(s, S => C.fire(S, cell.x, cell.y));
    t.step(1 - s);          // the target hears the shot
    t.cut();                // its answer dies on the wire
    assert.ok(t.P[s].pending);
    t.connect();
    t.drain();
    settled(t);
    assert.equal(t.P[s].out[C.key(cell.x, cell.y)], 'hit');
    assert.equal(Object.keys(t.P[1 - s].inc).length, 1);
    assert.equal(t.fx[1 - s].filter(f => f === 'incoming').length, 1);
    assert.equal(t.fx[s].filter(f => f === 'result').length, 1);
});

test('changing the board sends an already ready joiner back to placing', () => {
    const t = new Table(6);
    t.do(1, ready(t));
    t.drain();
    assert.ok(t.P[0].oppReady);
    t.do(0, S => C.setMode(S, 'classic', t.env));
    t.drain();
    settled(t);
    assert.equal(t.P[1].mode, 'classic');
    assert.equal(t.P[1].meReady, false);
    assert.equal(t.P[1].ships.length, 10);
    assert.equal(t.P[0].oppReady, false);

    // the joiner readies for the old board while the next change is still in flight
    t.do(0, S => C.setMode(S, 'quick', t.env));
    t.do(1, ready(t));
    t.drain();
    settled(t);
    assert.equal(t.P[0].oppReady, false);
    assert.equal(t.P[1].meReady, false);
    assert.equal(C.setMode(t.P[1], 'classic', t.env).send.length, 0, 'only the host picks the board');

    // there and back again while a ready for the first board is in flight: the name matches, the ready is still void
    t.do(1, ready(t));
    t.do(0, S => C.setMode(S, 'classic', t.env));
    t.do(0, S => C.setMode(S, 'quick', t.env));
    t.drain();
    settled(t);
    assert.equal(t.P[0].oppReady, false);
    assert.equal(t.P[1].meReady, false);
    begin(t);
    settled(t);
});

test('two surrenders that cross: the host takes the loss', () => {
    const t = new Table(8);
    begin(t);
    t.do(0, S => C.surrender(S, t.env));
    t.do(1, S => C.surrender(S, t.env));
    t.drain();
    settled(t);
    assert.equal(t.P[0].winner, 'opp');
    assert.equal(t.P[1].winner, 'me');
    assert.deepEqual(plain(t.P[1].score), { me: 1, opp: 0 });
    t.cut();
    t.connect();
    t.drain();
    settled(t, 'after reconnect');
    assert.deepEqual(plain(t.P[1].score), { me: 1, opp: 0 });
});

test('a surrender that crosses the decisive shot loses to the sinking', () => {
    for (const quitter of ['shooter', 'target']) {
        const t = new Table(9);
        begin(t);
        const s = shooter(t);
        playOut(t, s, 1);
        const last = targets(t, s, true)[0];
        t.do(s, S => C.fire(S, last.x, last.y));
        t.do(quitter === 'shooter' ? s : 1 - s, S => C.surrender(S, t.env));
        t.drain();
        settled(t, quitter);
        assert.equal(t.P[s].winner, 'me', quitter);
        assert.deepEqual(plain(t.P[s].score), { me: 1, opp: 0 }, quitter);
    }
});

test('a rematch needs both, and the loser opens the next round', () => {
    const t = new Table(10);
    begin(t);
    const s = shooter(t);
    playOut(t, s);
    t.do(s, S => C.rematch(S, t.env));
    t.drain();
    assert.equal(t.P[0].g, 1, 'one request does not start a round');
    assert.ok(t.fx[1 - s].includes('oppRematch'));
    t.do(1 - s, S => C.rematch(S, t.env));
    t.drain();
    settled(t);
    assert.equal(t.P[0].g, 2);
    assert.equal(t.P[0].phase, 'place');
    assert.equal(t.P[0].first, t.P[1 - s].role, 'loser opens');
    assert.equal(t.P[1].first, t.P[1 - s].role);
    assert.equal(t.P[s].score.me, 1, 'score survives the rematch');
    begin(t);
    assert.equal(shooter(t), 1 - s);
});

test('a rematch agreed while the connection was down is caught up on reconnect', () => {
    for (const late of [0, 1]) {
        const t = new Table(12);
        begin(t);
        playOut(t, shooter(t));
        t.do(1 - late, S => C.rematch(S, t.env));
        t.drain();
        t.cut();
        t.do(late, S => C.rematch(S, t.env));        // starts round 2 here; the other phone never hears it
        assert.equal(t.P[late].g, 2);
        assert.equal(t.P[1 - late].g, 1);
        t.connect();
        t.drain();
        settled(t, 'late=' + late);
        assert.equal(t.P[1 - late].g, 2);
        begin(t);
        settled(t);
    }
});

test('a third phone taking the seat starts a fresh round and score', () => {
    const t = new Table(13);
    begin(t);
    playOut(t, 0);
    t.do(0, S => C.rematch(S, t.env));
    t.do(1, S => C.rematch(S, t.env));
    t.drain();
    begin(t);
    assert.deepEqual(plain(t.P[0].score), { me: 1, opp: 0 });
    t.cut();
    t.P[1] = C.create('TEST', 'join', 'someone-else', t.env);
    t.connect();
    t.drain();
    settled(t);
    assert.equal(t.P[0].phase, 'place');
    assert.equal(t.P[0].g, 3);
    assert.deepEqual(plain(t.P[0].score), { me: 0, opp: 0 });
    assert.ok(t.fx[0].includes('newPeer'));
    begin(t);
    settled(t);
});

// Both phones act at random over a wire that delays, duplicates and drops, with the board changing,
// surrenders and rematches thrown in. Whenever the wire has settled the two states must agree.
function simulate(seed, steps) {
    const t = new Table(seed), rnd = t.rng;
    const act = i => {
        const S = t.P[i], x = rnd();
        if (S.phase === 'place') {
            if (!S.meReady && x < 0.4) t.do(i, ready(t));
            else if (x < 0.5) t.do(i, s => C.setMode(s, s.mode === 'quick' ? 'classic' : 'quick', t.env));
            else if (x < 0.6) C.shuffle(S, t.env);
        } else if (S.phase === 'battle') {
            if (x < 0.02) t.do(i, s => C.surrender(s, t.env));
            else if (S.turn === 'me' && !S.pending) {
                const ships = targets(t, i, true), water = targets(t, i, false);
                const pool = ships.length && (rnd() < 0.6 || !water.length) ? ships : water;
                const cell = pool[Math.floor(rnd() * pool.length)];
                t.do(i, s => C.fire(s, cell.x, cell.y));
            }
        } else if (x < 0.4) t.do(i, s => C.rematch(s, t.env));
    };
    const settle = k => {
        if (rnd() < 0.5) { t.cut(); t.connect(); }
        else if (!t.up) t.connect();
        t.drain();
        settled(t, `seed=${seed} step=${k}`);
    };
    let rounds = 0;
    for (let k = 0; k < steps; k++) {
        const x = rnd();
        if (!t.up) {
            if (x < 0.3) t.connect();
            else act(x < 0.65 ? 0 : 1);         // done offline: nothing is sent, the reconnect has to make up for it
        } else if (x < 0.03) t.cut();
        else if (x < 0.55 && (t.q[0].length || t.q[1].length)) {
            const both = t.q[0].length && t.q[1].length;
            t.step(both ? (rnd() < 0.5 ? 0 : 1) : t.q[0].length ? 0 : 1, rnd() < 0.25);
        } else act(rnd() < 0.5 ? 0 : 1);
        if (k % 89 === 88) settle(k);
        rounds = Math.max(rounds, t.P[0].g, t.P[1].g);
    }
    settle(steps);
    return rounds;
}

test('random play over a lossy wire always settles into agreement', () => {
    const seeds = Number(process.env.SV_SEEDS) || 400;     // SV_SEEDS=5000 for a longer hunt
    let rounds = 0;
    for (let seed = 1; seed <= seeds; seed++) rounds += simulate(seed, 700);
    assert.ok(rounds > 2 * seeds, `simulation should get through many rounds, got ${rounds}`);
});
