/// <reference types="node" />
import { expect } from "vitest";
import {
  countTcpStates,
  describeTcpPressure,
  ephemeralHeadroom,
  measureTcpPressure,
  parseEphemeralRange,
  waitForPortHeadroom,
  type ITcpPressureVerdict,
} from "../helpers/tcpPressure.js";

// Sorties RÉELLES des trois systèmes, tronquées : la grammaire est injectée,
// le relevé s'éprouve sans machine Windows (#1167).
const WINDOWS_NETSTAT = [
  "",
  "Active Connections",
  "",
  "  Proto  Local Address          Foreign Address        State",
  "  TCP    0.0.0.0:5152           0.0.0.0:0              LISTENING",
  "  TCP    127.0.0.1:5152         127.0.0.1:50001        TIME_WAIT",
  "  TCP    127.0.0.1:5152         127.0.0.1:50002        TIME_WAIT",
  "  TCP    127.0.0.1:50003        127.0.0.1:5151         TIME_WAIT",
  "  TCP    127.0.0.1:51520        127.0.0.1:443          TIME_WAIT",
  "  TCP    127.0.0.1:5152         127.0.0.1:50004        ESTABLISHED",
].join("\r\n");

const MACOS_NETSTAT = [
  "Active Internet connections (including servers)",
  "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)",
  "tcp4       0      0  127.0.0.1.5152         127.0.0.1.50001        TIME_WAIT",
  "tcp4       0      0  127.0.0.1.50002        127.0.0.1.5152         ESTABLISHED",
  "tcp4       0      0  127.0.0.1.5152         *.*                    LISTEN",
].join("\n");

const LINUX_SS = [
  "State      Recv-Q Send-Q Local Address:Port  Peer Address:Port Process",
  "LISTEN     0      511        127.0.0.1:5152       0.0.0.0:*",
  "TIME-WAIT  0      0          127.0.0.1:41000    127.0.0.1:5152",
  "TIME-WAIT  0      0          127.0.0.1:41001    127.0.0.1:5152",
  "ESTAB      0      0          127.0.0.1:41002    127.0.0.1:5152",
].join("\n");

const WINDOWS_NETSH = [
  "",
  "Protocol tcp Dynamic Port Range",
  "---------------------------------",
  "Start Port      : 49152",
  "Number of Ports : 16384",
  "",
].join("\r\n");

describe("pression sur les ports — tables TCP des trois systèmes (#1167)", () => {
  it("Windows : TIME_WAIT comptés, le port isolé sans confondre 51520 avec 5152", () => {
    expect(countTcpStates(WINDOWS_NETSTAT, 5152)).to.deep.equal({
      timeWait: 4,
      timeWaitOnPort: 2,
      established: 1,
    });
  });

  it("macOS : le port suit un point, LISTEN n'est pas une connexion établie", () => {
    expect(countTcpStates(MACOS_NETSTAT, 5152)).to.deep.equal({
      timeWait: 1,
      timeWaitOnPort: 1,
      established: 1,
    });
  });

  it("Linux (ss) : TIME-WAIT et ESTAB, à trait d'union et abrégé", () => {
    expect(countTcpStates(LINUX_SS, 5152)).to.deep.equal({
      timeWait: 2,
      timeWaitOnPort: 2,
      established: 1,
    });
  });
});

describe("pression sur les ports — plage éphémère des trois systèmes", () => {
  it("Windows (netsh) : premier port et nombre", () => {
    expect(parseEphemeralRange(WINDOWS_NETSH)).to.deep.equal({
      first: 49152,
      count: 16384,
    });
  });

  it("Linux (/proc) et macOS (sysctl) : deux bornes, inclusives", () => {
    expect(parseEphemeralRange("32768\t60999\n")).to.deep.equal({
      first: 32768,
      count: 28232,
    });
    expect(parseEphemeralRange("49152 65535")).to.deep.equal({
      first: 49152,
      count: 16384,
    });
  });

  it("grammaire inconnue ou bornes inversées : null, jamais une plage inventée", () => {
    expect(parseEphemeralRange("Le système ne trouve pas")).to.equal(null);
    expect(parseEphemeralRange("60000 1000")).to.equal(null);
  });
});

describe("pression sur les ports — relevé constaté", () => {
  it("sans outil qui réponde, le relevé le DIT au lieu de rendre zéro", () => {
    const line = describeTcpPressure(
      {
        supported: false,
        data: { states: null, range: null, source: "aucun outil n'a répondu" },
      },
      5152,
    );
    expect(line).to.equal("[ports] non mesurable — aucun outil n'a répondu");
  });

  // Une image `node:*-slim` n'a ni `ss` ni `netstat` : la capacité ne s'exige
  // pas, c'est la cohérence entre le verdict et la ligne rendue qui se prouve.
  // Le relevé lance de VRAIES commandes, chacune plafonnée à 5 s : sous Windows
  // `netstat` puis `netsh` — le délai de 5 s de vitest tombait (forge Windows).
  it(
    "sur cette machine, la ligne rendue suit le verdict de capacité",
    { timeout: 30_000 },
    () => {
      const verdict = measureTcpPressure(5152);
      const line = describeTcpPressure(verdict, 5152);
      if (verdict.supported) {
        expect(line).to.match(
          /^\[ports\] TIME_WAIT \d+ \(dont \d+ sur 5152\), établies \d+ — .+ \((ss -tan|netstat -an -p tcp)/,
        );
      } else {
        expect(line).to.match(/^\[ports\] non mesurable — /);
      }
    },
  );
});

/** Un relevé Windows fabriqué : la plage par défaut, `timeWait` connexions. */
const windowsVerdict = (timeWait: number): ITcpPressureVerdict => ({
  supported: true,
  data: {
    states: { timeWait, timeWaitOnPort: 0, established: 0 },
    range: { first: 49152, count: 16384 },
    source: "netstat -an -p tcp, netsh dynamicport",
  },
});

/** Mesures rejouées dans l'ordre, horloge qui avance de chaque attente. */
function replay(timeWaits: readonly number[]) {
  let clock = 0;
  let calls = 0;
  const waits: number[] = [];
  return {
    waits,
    calls: () => calls,
    deps: {
      measure: () =>
        windowsVerdict(timeWaits[Math.min(calls++, timeWaits.length - 1)] ?? 0),
      now: () => clock,
      delay: (ms: number) => {
        waits.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    },
  };
}

describe("pression sur les ports — attendre des ports libres (#1167)", () => {
  it("ports libres = plage moins TIME_WAIT ; sans plage lue, aucune estimation", () => {
    expect(ephemeralHeadroom(windowsVerdict(11516))).to.equal(4868);
    expect(
      ephemeralHeadroom({
        supported: true,
        data: { ...windowsVerdict(10).data, range: null },
      }),
    ).to.equal(null);
  });

  it("assez de ports : rend le relevé sans attendre", async () => {
    const r = replay([1000]);
    const line = await waitForPortHeadroom(5152, 4000, 150_000, r.deps);
    expect(r.waits).to.deep.equal([]);
    expect(line).to.match(/^\[ports\] TIME_WAIT 1000 /);
  });

  it("une mesure lente n'est pas une attente : aucune attente annoncée (vu sur la forge Windows)", async () => {
    let clock = 0;
    const line = await waitForPortHeadroom(5152, 4000, 150_000, {
      measure: () => {
        clock += 1_500; // `netstat` sous Windows : une seconde et demie
        return windowsVerdict(30);
      },
      now: () => clock,
      delay: () => Promise.reject(new Error("aucune attente n'était due")),
    });
    expect(line).to.not.match(/attente/);
  });

  it("la plage du job Windows (70 % prise) : attend que des ports soient RENDUS", async () => {
    const r = replay([13500, 12800, 12000]);
    const line = await waitForPortHeadroom(5152, 4000, 150_000, r.deps);
    expect(r.calls()).to.equal(3);
    expect(line).to.match(
      /TIME_WAIT 12000 .* — 4 s d'attente pour 4000 ports libres$/,
    );
  });

  it("jamais rendus : échoue à l'échéance, relevé dans le message", async () => {
    const r = replay([15000]);
    await expect(
      waitForPortHeadroom(5152, 4000, 10_000, r.deps),
    ).rejects.toThrow(
      /^ports éphémères saturés : 1384 libres, 4000 exigés, après 10 s — \[ports\] TIME_WAIT 15000 /,
    );
  });

  it("non mesurable : n'attend pas, et le dit", async () => {
    const r = replay([]);
    const line = await waitForPortHeadroom(5152, 4000, 150_000, {
      ...r.deps,
      measure: () => ({
        supported: false,
        data: { states: null, range: null, source: "aucun outil n'a répondu" },
      }),
    });
    expect(r.waits).to.deep.equal([]);
    expect(line).to.equal("[ports] non mesurable — aucun outil n'a répondu");
  });
});
