export const n = (x: number, d = 0) => x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
export const pct = (x: number) => `${Math.round(x * 100)}%`;
export const tbps = (x: number) => `${n(x, x < 10 ? 1 : 0)} Tbps`;
export const ms = (x: number | null) => (x === null ? "—" : `${Math.round(x)} ms`);
export const hour = (h: number) => `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, "0")}m`;
export const TYPE_LABEL: Record<string, string> = {
  submarine_cable: "submarine cable", terrestrial_link: "land link", landing_station: "landing station", data_center: "data centre",
  substation: "substation", power_plant: "power plant", pipeline: "pipeline", port: "port",
};
export const SHAPE: Record<string, string> = { landing_station: "●", data_center: "■", substation: "◆", power_plant: "▲", port: "◎", submarine_cable: "━", terrestrial_link: "─", pipeline: "┅" };
export const stateText = { up: "up", backup: "on generators", down: "down" } as const;
export const utilText = (u: number) => (u >= 0.999 ? "full" : u > 0.81 ? "in reserve" : "normal");
