// Every group, ledger and history query goes through here. Each function takes the signed-in userId first
// and checks group_memberships before it reads or writes anything. Rooms belong to no tenant (code + device).
import { billOf, type RoomState } from "../room/ops";
import { randomInt } from "node:crypto";
import { sql, tx, type Q } from ".";
import { entryIsBalanced, ledgerPlan, netBalances, type LedgerEntry, type Person } from "../money/ledger";

export type Role = "owner" | "editor";
export type GroupKind = "flat" | "lunch" | "trip" | "other";
export interface GroupSummary { id: string; name: string; kind: GroupKind; role: Role; people: number; entries: number; myNet: number | null; lastAt: string | null }
export interface GroupFull {
  id: string;
  name: string;
  kind: GroupKind;
  role: Role;
  inviteCode: string | null;
  people: Person[];
  entries: LedgerEntry[];
  net: Record<string, number>;
  me: string | null;
  /** the latest UPI ID change per person in the last 30 days: who made it and when */
  vpaChanges: Record<string, { by: string; at: string }>;
}

const CROCK = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A real UUID: anything else would only make Postgres throw, so it is simply "not found". */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const inviteCode = () => Array.from({ length: 10 }, () => CROCK[randomInt(32)]).join("");

/** A person's balance from live entries only: struck-out entries keep their trace but stop counting. */
const NET_OF = (p: string) => `coalesce((select sum(e.total_paise) from ledger_entries e where e.payer_person_id = ${p}.id and e.deleted_at is null), 0)
      - coalesce((select sum(s.owed_paise) from ledger_shares s join ledger_entries e on e.id = s.entry_id where s.person_id = ${p}.id and e.deleted_at is null), 0)`;

async function roleOf(q: Q | null, userId: string, groupId: string): Promise<Role | null> {
  if (!UUID.test(groupId)) return null;
  const text = `select role from group_memberships where group_id = $1 and user_id = $2`;
  const rows = q ? await q.query<{ role: Role }>(text, [groupId, userId]) : await sql<{ role: Role }>(text, [groupId, userId]);
  return rows[0]?.role ?? null;
}

/** The caller's role in a group, or null when they are not a member. */
export const roleIn = (userId: string, groupId: string) => roleOf(null, userId, groupId);

export async function listGroups(userId: string): Promise<GroupSummary[]> {
  const rows = await sql<{ id: string; name: string; kind: GroupKind; role: Role; people: number; entries: number; last_at: string | null; my_net: string | null }>(
    `select g.id, g.name, g.kind, gm.role,
            (select count(*)::int from group_people p where p.group_id = g.id) as people,
            (select count(*)::int from ledger_entries e where e.group_id = g.id and e.deleted_at is null) as entries,
            (select max(created_at) from ledger_entries e where e.group_id = g.id and e.deleted_at is null) as last_at,
            (select ${NET_OF("p")} from group_people p where p.group_id = g.id and p.user_id = $1 limit 1) as my_net
       from group_memberships gm join groups g on g.id = gm.group_id
      where gm.user_id = $1
      order by coalesce((select max(created_at) from ledger_entries e where e.group_id = g.id and e.deleted_at is null), g.created_at) desc`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, role: r.role, people: r.people, entries: r.entries, lastAt: r.last_at, myNet: r.my_net == null ? null : Number(r.my_net) }));
}

export async function createGroup(userId: string, name: string, kind: GroupKind, people: { name: string; vpa: string | null }[]): Promise<string> {
  return tx(async (q) => {
    const me = await q.query<{ display_name: string; default_vpa: string | null }>(`select display_name, default_vpa from users where id = $1`, [userId]);
    const g = await q.query<{ id: string }>(`insert into groups (owner_id, name, kind, invite_code) values ($1, $2, $3, $4) returning id`, [userId, name, kind, inviteCode()]);
    const id = g[0].id;
    await q.query(`insert into group_memberships (group_id, user_id, role) values ($1, $2, 'owner')`, [id, userId]);
    await q.query(`insert into group_people (group_id, name, user_id, vpa, seat) values ($1, $2, $3, $4, 1)`, [id, (me[0]?.display_name ?? "Main").slice(0, 24), userId, me[0]?.default_vpa ?? null]);
    let seat = 2;
    for (const p of people.slice(0, 19)) await q.query(`insert into group_people (group_id, name, vpa, seat) values ($1, $2, $3, $4)`, [id, p.name, p.vpa, seat++]);
    return id;
  });
}

async function peopleOf(q: Q | null, groupId: string): Promise<Person[]> {
  const text = `select id, name, seat, vpa, user_id from group_people where group_id = $1 order by seat`;
  const rows = q ? await q.query<{ id: string; name: string; seat: number; vpa: string | null; user_id: string | null }>(text, [groupId]) : await sql<{ id: string; name: string; seat: number; vpa: string | null; user_id: string | null }>(text, [groupId]);
  return rows.map((r) => ({ id: r.id, name: r.name, seat: Number(r.seat), vpa: r.vpa, userId: r.user_id }));
}

type EntryRow = {
  id: string; kind: LedgerEntry["kind"]; payer_person_id: string; description: string | null; total_paise: string; created_at: string; room_code: string | null; dishes: string | null;
  created_by: string | null; deleted_by: string | null; deleted_at: string | null; deleted_by_name: string | null; shares: { p: string; o: number }[] | null;
};
type Viewer = { userId: string; owner: boolean };
const toEntry = (r: EntryRow, v?: Viewer): LedgerEntry => ({
  id: r.id,
  kind: r.kind,
  payerId: r.payer_person_id,
  description: r.description ?? "",
  total: Number(r.total_paise),
  createdAt: new Date(r.created_at).toISOString(),
  roomCode: r.room_code?.trim() ?? null,
  dishes: r.dishes,
  shares: (r.shares ?? []).map((s) => ({ personId: s.p, owed: Number(s.o) })),
  deletedAt: r.deleted_at ? new Date(r.deleted_at).toISOString() : null,
  deletedBy: r.deleted_at ? r.deleted_by_name ?? "Kisi" : null,
  canRestore: !!r.deleted_at && !!v && (v.owner || r.created_by === v.userId || r.deleted_by === v.userId),
  canPurge: !!v && (v.owner || r.created_by === v.userId),
});
const ENTRY_SELECT = `select e.id, e.kind, e.payer_person_id, e.description, e.total_paise, e.created_at, e.room_code, e.dishes, e.created_by, e.deleted_by, e.deleted_at,
    case when e.deleted_at is null then null
         else coalesce((select p.name from group_people p where p.group_id = e.group_id and p.user_id = e.deleted_by limit 1), (select u.display_name from users u where u.id = e.deleted_by), 'Kisi') end as deleted_by_name,
    (select json_agg(json_build_object('p', s.person_id, 'o', s.owed_paise)) from ledger_shares s where s.entry_id = e.id) as shares
  from ledger_entries e`;

export async function getGroup(userId: string, groupId: string): Promise<GroupFull | null> {
  const role = await roleOf(null, userId, groupId);
  if (!role) return null;
  const [g, people, entries, changes] = await Promise.all([
    sql<{ name: string; kind: GroupKind; invite_code: string | null }>(`select name, kind, invite_code from groups where id = $1`, [groupId]),
    peopleOf(null, groupId),
    sql<EntryRow>(`${ENTRY_SELECT} where e.group_id = $1 order by e.created_at desc limit 400`, [groupId]),
    // a person setting their own first UPI ID is not news; every other change is shown on the page
    sql<{ person_id: string; by: string | null; at: string }>(
      `select distinct on (c.person_id) c.person_id, c.changed_by_name as by, c.created_at as at
         from group_vpa_changes c join group_people p on p.id = c.person_id
        where c.group_id = $1 and c.created_at > now() - interval '30 days'
          and not (c.old_vpa is null and c.changed_by is not distinct from p.user_id)
        order by c.person_id, c.created_at desc`,
      [groupId],
    ),
  ]);
  if (!g[0]) return null;
  // balances come from every live entry, not only the 400 shown
  const sums = await sql<{ id: string; net: string }>(`select p.id, ${NET_OF("p")} as net from group_people p where p.group_id = $1`, [groupId]);
  const net = Object.fromEntries(sums.map((s) => [s.id, Number(s.net)]));
  const viewer = { userId, owner: role === "owner" };
  return {
    id: groupId,
    name: g[0].name,
    kind: g[0].kind,
    role,
    inviteCode: role === "owner" ? g[0].invite_code : null,
    people,
    entries: entries.map((r) => toEntry(r, viewer)),
    net,
    me: people.find((p) => p.userId === userId)?.id ?? null,
    vpaChanges: Object.fromEntries(changes.map((c) => [c.person_id, { by: c.by || "Kisi", at: new Date(c.at).toISOString() }])),
  };
}

export async function balances(userId: string, groupId: string) {
  const g = await getGroup(userId, groupId);
  if (!g) return null;
  return { net: g.net, plan: ledgerPlan(g.net), people: g.people };
}

export async function renameGroup(userId: string, groupId: string, name: string) {
  const role = await roleOf(null, userId, groupId);
  if (!role) return false;
  await sql(`update groups set name = $2 where id = $1`, [groupId, name]);
  return true;
}

export async function deleteGroup(userId: string, groupId: string): Promise<"ok" | "forbidden" | "failed"> {
  if ((await roleOf(null, userId, groupId)) !== "owner") return "forbidden";
  try {
    await tx(async (q) => {
      // entries first, so nothing that points at the group's people is left behind
      await q.query(`delete from ledger_entries where group_id = $1`, [groupId]);
      await q.query(`delete from groups where id = $1`, [groupId]);
    });
    return "ok";
  } catch {
    return "failed";
  }
}

/** The name a change is signed with: how the group knows that person, else their account name. */
async function signer(q: Q, groupId: string, userId: string) {
  const r = await q.query<{ name: string }>(
    `select coalesce((select name from group_people where group_id = $1 and user_id = $2 limit 1), (select display_name from users where id = $2), 'Kisi') as name`,
    [groupId, userId],
  );
  return r[0]?.name ?? "Kisi";
}

async function noteVpa(q: Q, groupId: string, personId: string, userId: string, before: string | null, after: string | null) {
  if ((before ?? null) === (after ?? null)) return;
  await q.query(
    `insert into group_vpa_changes (group_id, person_id, changed_by, changed_by_name, old_vpa, new_vpa) values ($1, $2, $3, $4, $5, $6)`,
    [groupId, personId, userId, await signer(q, groupId, userId), before, after],
  );
}

/**
 * Add people, or edit a name / UPI ID. Seats are kept, so "same seating as last time" stays stable.
 * A person who has joined with their own account is theirs alone: only they change their name or UPI ID
 * (from their own account). Everyone else can still fix the names nobody has claimed yet, and every UPI ID
 * change is written down with who made it.
 */
export async function upsertPeople(userId: string, groupId: string, people: { id?: string; name: string; vpa: string | null }[]): Promise<{ people: Person[]; refused: string[] } | null> {
  return tx(async (q) => {
    if (!(await roleOf(q, userId, groupId))) return null;
    const refused: string[] = [];
    for (const p of people) {
      if (p.id) {
        const cur = await q.query<{ id: string; name: string; vpa: string | null; user_id: string | null }>(`select id, name, vpa, user_id from group_people where id = $1 and group_id = $2 for update`, [p.id, groupId]);
        const row = cur[0];
        if (!row) continue;
        if (row.user_id && row.user_id !== userId) {
          if (row.name !== p.name || (row.vpa ?? null) !== (p.vpa ?? null)) refused.push(row.name);
          continue;
        }
        await q.query(`update group_people set name = $3, vpa = $4 where id = $1 and group_id = $2`, [p.id, groupId, p.name, p.vpa]);
        await noteVpa(q, groupId, row.id, userId, row.vpa, p.vpa);
      } else {
        const n = await q.query<{ c: number; s: number }>(`select count(*)::int as c, coalesce(max(seat), 0)::int as s from group_people where group_id = $1`, [groupId]);
        if (n[0].c >= 20) break;
        await q.query(`insert into group_people (group_id, name, vpa, seat) values ($1, $2, $3, $4)`, [groupId, p.name, p.vpa, n[0].s + 1]);
      }
    }
    return { people: await peopleOf(q, groupId), refused };
  });
}

/** "Mera UPI ID": the account's own default, copied onto that person in every group, each change written down. */
export async function setMyVpa(userId: string, vpa: string | null) {
  await tx(async (q) => {
    await q.query(`update users set default_vpa = $2 where id = $1`, [userId, vpa]);
    const mine = await q.query<{ id: string; group_id: string; vpa: string | null }>(`select id, group_id, vpa from group_people where user_id = $1 for update`, [userId]);
    for (const p of mine) {
      if ((p.vpa ?? null) === (vpa ?? null)) continue;
      await q.query(`update group_people set vpa = $2 where id = $1`, [p.id, vpa]);
      await noteVpa(q, p.group_id, p.id, userId, p.vpa, vpa);
    }
  });
}

export async function rotateInvite(userId: string, groupId: string) {
  if ((await roleOf(null, userId, groupId)) !== "owner") return null;
  const code = inviteCode();
  await sql(`update groups set invite_code = $2 where id = $1`, [groupId, code]);
  return code;
}

/** What an invite link shows before joining: the code itself is the permission to see the group name. */
export async function inviteInfo(code: string) {
  if (!/^[0-9A-HJKMNP-TV-Z]{10}$/.test(code)) return null;
  const g = await sql<{ id: string; name: string; kind: GroupKind; owner: string }>(
    `select g.id, g.name, g.kind, u.display_name as owner from groups g join users u on u.id = g.owner_id where g.invite_code = $1`,
    [code],
  );
  if (!g[0]) return null;
  const open = await sql<{ id: string; name: string; seat: number }>(`select id, name, seat from group_people where group_id = $1 and user_id is null order by seat`, [g[0].id]);
  return { ...g[0], openSeats: open.map((p) => ({ ...p, seat: Number(p.seat) })) };
}

export async function joinByInvite(userId: string, code: string, personId: string | null) {
  return tx(async (q) => {
    const g = await q.query<{ id: string }>(`select id from groups where invite_code = $1 for update`, [code]);
    if (!g[0]) return null;
    const groupId = g[0].id;
    await q.query(`insert into group_memberships (group_id, user_id, role) values ($1, $2, 'editor') on conflict do nothing`, [groupId, userId]);
    const already = await q.query(`select 1 from group_people where group_id = $1 and user_id = $2`, [groupId, userId]);
    if (!already.length) {
      const took = personId ? await q.query(`update group_people set user_id = $3 where id = $2 and group_id = $1 and user_id is null returning id`, [groupId, personId, userId]) : [];
      if (!took.length) {
        const u = await q.query<{ display_name: string; default_vpa: string | null }>(`select display_name, default_vpa from users where id = $1`, [userId]);
        const n = await q.query<{ c: number; s: number }>(`select count(*)::int as c, coalesce(max(seat), 0)::int as s from group_people where group_id = $1`, [groupId]);
        if (n[0].c < 20) await q.query(`insert into group_people (group_id, name, user_id, vpa, seat) values ($1, $2, $3, $4, $5)`, [groupId, (u[0]?.display_name ?? "Dost").slice(0, 24), userId, u[0]?.default_vpa ?? null, n[0].s + 1]);
      }
    }
    return groupId;
  });
}

export async function addEntry(
  userId: string,
  groupId: string,
  e: { id?: string; kind: "expense" | "settlement"; payerId: string; description: string; total: number; shares: { personId: string; owed: number }[] },
): Promise<LedgerEntry | { error: string } | null> {
  return tx(async (q) => {
    if (!(await roleOf(q, userId, groupId))) return null;
    if (!entryIsBalanced(e)) return { error: "err.sharesTotal" };
    const ids = new Set((await peopleOf(q, groupId)).map((p) => p.id));
    if (!ids.has(e.payerId) || e.shares.some((s) => !ids.has(s.personId))) return { error: "err.notInGroup" };
    if (e.kind === "settlement" && (e.shares.length !== 1 || e.shares[0].personId === e.payerId)) return { error: "err.settlementOne" };
    const row = await q.query<{ id: string }>(
      `insert into ledger_entries (id, group_id, kind, payer_person_id, description, total_paise, created_by)
       values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7) on conflict (id) do nothing returning id`,
      [e.id ?? null, groupId, e.kind, e.payerId, e.description.slice(0, 80), e.total, userId],
    );
    if (!row[0]) {
      // the same client id twice: repeat-safe, return what is stored
      const ex = await q.query<EntryRow>(`${ENTRY_SELECT} where e.id = $1 and e.group_id = $2`, [e.id, groupId]);
      return ex[0] ? toEntry(ex[0], { userId, owner: false }) : { error: "err.entryElsewhere" };
    }
    for (const s of e.shares) await q.query(`insert into ledger_shares (entry_id, person_id, owed_paise) values ($1, $2, $3)`, [row[0].id, s.personId, s.owed]);
    const out = await q.query<EntryRow>(`${ENTRY_SELECT} where e.id = $1`, [row[0].id]);
    return toEntry(out[0], { userId, owner: false });
  });
}

/**
 * "Kaat do": anyone in the group can strike an entry out. It stays in Saare kharche, crossed through with who
 * did it, and stops counting in the balances. Whoever wrote it, whoever struck it, or the owner can bring it back.
 */
export async function strikeEntry(userId: string, groupId: string, entryId: string): Promise<LedgerEntry | null> {
  const role = await roleOf(null, userId, groupId);
  if (!role || !UUID.test(entryId)) return null;
  await sql(`update ledger_entries set deleted_at = now(), deleted_by = $3 where id = $1 and group_id = $2 and deleted_at is null`, [entryId, groupId, userId]);
  const r = await sql<EntryRow>(`${ENTRY_SELECT} where e.id = $1 and e.group_id = $2`, [entryId, groupId]);
  return r[0] ? toEntry(r[0], { userId, owner: role === "owner" }) : null;
}

export async function restoreEntry(userId: string, groupId: string, entryId: string): Promise<LedgerEntry | "forbidden" | null> {
  const role = await roleOf(null, userId, groupId);
  if (!role || !UUID.test(entryId)) return null;
  const r = await sql<{ id: string }>(
    `update ledger_entries set deleted_at = null, deleted_by = null
      where id = $1 and group_id = $2 and deleted_at is not null and ($4 or created_by = $3 or deleted_by = $3) returning id`,
    [entryId, groupId, userId, role === "owner"],
  );
  const e = await sql<EntryRow>(`${ENTRY_SELECT} where e.id = $1 and e.group_id = $2`, [entryId, groupId]);
  if (!e[0]) return null;
  if (!r.length && e[0].deleted_at) return "forbidden";
  return toEntry(e[0], { userId, owner: role === "owner" });
}

/** Erasing for good is only for whoever wrote the entry, or the group's owner. */
export async function purgeEntry(userId: string, groupId: string, entryId: string): Promise<"ok" | "forbidden" | null> {
  const role = await roleOf(null, userId, groupId);
  if (!role || !UUID.test(entryId)) return null;
  const r = await sql<{ id: string }>(`delete from ledger_entries where id = $1 and group_id = $2 and ($4 or created_by = $3) returning id`, [entryId, groupId, userId, role === "owner"]);
  if (r.length) return "ok";
  const still = await sql(`select 1 from ledger_entries where id = $1 and group_id = $2`, [entryId, groupId]);
  return still.length ? "forbidden" : null;
}

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  // a leading = + - @ would run as a formula in a spreadsheet; plain numbers (a balance of -225.00) stay numbers
  const safe = /^-?\d+(\.\d+)?$/.test(s) ? s : /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export async function exportCsv(userId: string, groupId: string): Promise<{ name: string; csv: string } | null> {
  const role = await roleOf(null, userId, groupId);
  if (!role) return null;
  const g = await sql<{ name: string }>(`select name from groups where id = $1`, [groupId]);
  const people = await peopleOf(null, groupId);
  const rows = (await sql<EntryRow>(`${ENTRY_SELECT} where e.group_id = $1 and e.deleted_at is null order by e.created_at`, [groupId])).map((r) => toEntry(r));
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? "?";
  const head = ["date", "kind", "description", "paid_by", "total_inr", ...people.map((p) => `owes_${p.name}`)];
  const lines = rows.map((e) => [
    new Date(e.createdAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
    e.kind,
    e.description,
    name(e.payerId),
    (e.total / 100).toFixed(2),
    ...people.map((p) => ((e.shares.find((s) => s.personId === p.id)?.owed ?? 0) / 100).toFixed(2)),
  ]);
  const net = netBalances(people, rows);
  lines.push([], ["balance", "", "", "", "", ...people.map((p) => ((net[p.id] ?? 0) / 100).toFixed(2))] as string[]);
  return { name: g[0]?.name ?? "khata", csv: [head, ...lines].map((r) => r.map(csvCell).join(",")).join("\n") + "\n" };
}

/** Rooms hosted on the user's devices plus group bills, searchable by restaurant, date or dish. */
export async function history(userId: string, query: string) {
  // no half emoji or control characters in the search words: they travel to the database as JSON over HTTP
  const q = query.replace(/[\p{Cs}\p{Cc}]/gu, "").trim().slice(0, 40).replace(/[\uD800-\uDBFF]$/, "");
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  // the user's rooms come from two indexed lists (rooms they own, seats on their phones) instead of a look into every
  // live room, and a bill's whole snapshot is read only when it has no printed total to show
  const rooms = await sql<{ code: string; restaurant: string | null; created_at: string; status: string; printed: string | null; snapshot: RoomState | null; dishes: string | null; is_demo: boolean }>(
    `select r.code, r.restaurant, r.created_at, r.status, r.is_demo, r.printed_total_paise as printed,
            case when r.printed_total_paise is null then r.snapshot end as snapshot,
            (select string_agg(i.name, ', ' order by i.pos) from items i where i.room_code = r.code) as dishes
       from rooms r
      where r.expires_at > now()
        and r.code in (select o.code from rooms o where o.owner_user_id = $1
                       union select m.room_code from members m join devices d on d.id_hash = m.device_hash where d.user_id = $1)
        and ($2 = '' or r.restaurant ilike $3
             or exists (select 1 from items i where i.room_code = r.code and i.name ilike $3)
             or to_char(r.created_at at time zone 'Asia/Kolkata', 'DD Mon YYYY') ilike $3
             or to_char(r.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') ilike $3)
      order by r.created_at desc limit 60`,
    [userId, q, like],
  );
  const bills = await sql<{ id: string; group_id: string; group_name: string; description: string | null; created_at: string; total_paise: string; dishes: string | null; room_code: string | null }>(
    `select e.id, e.group_id, g.name as group_name, e.description, e.created_at, e.total_paise, e.dishes, e.room_code
       from ledger_entries e join groups g on g.id = e.group_id
       join group_memberships gm on gm.group_id = e.group_id and gm.user_id = $1
      where e.kind <> 'settlement' and e.deleted_at is null
        and ($2 = '' or e.description ilike $3 or e.dishes ilike $3
             or to_char(e.created_at at time zone 'Asia/Kolkata', 'DD Mon YYYY') ilike $3
             or to_char(e.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') ilike $3)
      order by e.created_at desc limit 60`,
    [userId, q, like],
  );
  return {
    // the bill's total as everyone paid it: the printed Grand Total, else every dish plus tax and charges
    rooms: rooms.map((r) => ({ code: r.code.trim(), restaurant: r.restaurant ?? "", createdAt: new Date(r.created_at).toISOString(), status: r.status, total: r.printed != null ? Number(r.printed) : r.snapshot ? billOf(r.snapshot).computedTotal : 0, dishes: r.dishes ?? "", demo: r.is_demo })),
    bills: bills.map((b) => ({ id: b.id, groupId: b.group_id, groupName: b.group_name, description: b.description ?? "", createdAt: new Date(b.created_at).toISOString(), total: Number(b.total_paise), dishes: b.dishes ?? "", roomCode: b.room_code?.trim() ?? null })),
  };
}

/**
 * A room opened from a group: map its seats onto the group's people. A seat that already carries a
 * personId keeps it, then names are matched, and anyone new is added to the group as a person.
 */
export async function seatsToPeople(q: Q, userId: string, groupId: string, members: { id: string; name: string; personId?: string | null }[]) {
  if (!(await roleOf(q, userId, groupId))) return null;
  const people = await peopleOf(q, groupId);
  const used = new Set<string>();
  const out: Record<string, string> = {};
  for (const m of members) {
    const p = (m.personId && people.find((x) => x.id === m.personId && !used.has(x.id))) || people.find((x) => !used.has(x.id) && x.name.trim().toLowerCase() === m.name.trim().toLowerCase());
    if (p) {
      used.add(p.id);
      out[m.id] = p.id;
    }
  }
  // the host's own seat is the signed-in user's person when nothing else matched
  const mine = people.find((p) => p.userId === userId);
  if (mine && members[0] && !out[members[0].id] && !used.has(mine.id)) {
    out[members[0].id] = mine.id;
    used.add(mine.id);
  }
  let seat = Math.max(0, ...people.map((p) => p.seat));
  for (const m of members) {
    if (out[m.id]) continue;
    if (seat >= 20) break;
    const r = await q.query<{ id: string }>(`insert into group_people (group_id, name, seat) values ($1, $2, $3) returning id`, [groupId, m.name.slice(0, 24), ++seat]);
    out[m.id] = r[0].id;
  }
  return out;
}

/**
 * "Khata band karo": the account and everything only it owns goes. Its sessions, passkeys and the groups it
 * made are deleted; in other people's groups its name stays on the entries (their hisaab needs it) but its UPI
 * ID is wiped, and the entries it wrote no longer point at it.
 */
export async function eraseUser(userId: string) {
  await tx(async (q) => {
    await q.query(`update group_vpa_changes set old_vpa = null, new_vpa = null where person_id in (select id from group_people where user_id = $1)`, [userId]);
    await q.query(`update group_people set vpa = null where user_id = $1`, [userId]);
    const owned = await q.query<{ id: string }>(`select id from groups where owner_id = $1`, [userId]);
    for (const g of owned) {
      await q.query(`delete from ledger_entries where group_id = $1`, [g.id]);
      await q.query(`delete from groups where id = $1`, [g.id]);
    }
    await q.query(`delete from sessions where user_id = $1`, [userId]);
    await q.query(`delete from passkeys where user_id = $1`, [userId]);
    await q.query(`delete from users where id = $1`, [userId]);
  });
}
