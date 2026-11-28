-- Trust in the khata: deleting a used group works, a struck entry keeps its trace, every UPI ID change is
-- written down with who made it, and an account can be erased without tripping the entries it wrote.

-- a group's people go with the group, and their entries and shares with them
alter table ledger_shares drop constraint if exists ledger_shares_person_id_fkey;
alter table ledger_shares add constraint ledger_shares_person_id_fkey foreign key (person_id) references group_people(id) on delete cascade;
alter table ledger_entries drop constraint if exists ledger_entries_payer_person_id_fkey;
alter table ledger_entries add constraint ledger_entries_payer_person_id_fkey foreign key (payer_person_id) references group_people(id) on delete cascade;

-- an erased account leaves its entries in other people's groups, just no longer pointing at it
alter table ledger_entries alter column created_by drop not null;
alter table ledger_entries drop constraint if exists ledger_entries_created_by_fkey;
alter table ledger_entries add constraint ledger_entries_created_by_fkey foreign key (created_by) references users(id) on delete set null;

-- "Kaat do" strikes an entry out instead of erasing it
alter table ledger_entries add column if not exists deleted_at timestamptz;
alter table ledger_entries add column if not exists deleted_by uuid references users(id) on delete set null;

-- who changed whose UPI ID, from what, to what, and when
create table if not exists group_vpa_changes (
  id bigserial primary key,
  group_id uuid not null references groups(id) on delete cascade,
  person_id uuid not null references group_people(id) on delete cascade,
  changed_by uuid references users(id) on delete set null,
  changed_by_name text check (char_length(changed_by_name) <= 40),
  old_vpa text,
  new_vpa text,
  created_at timestamptz not null default now()
);
create index if not exists group_vpa_changes_group_idx on group_vpa_changes (group_id, person_id, created_at desc);
