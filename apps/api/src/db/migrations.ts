export type Migration = { id: string; sql: string };

export const MIGRATIONS: Migration[] = [
  {
    id: "001_baseline",
    sql: `
      create table if not exists users (
        address text primary key,
        role text not null,
        company_approved boolean not null default false,
        created_at timestamptz not null default now()
      );

      create table if not exists bounties (
        address text primary key,
        title text not null,
        description text not null,
        reward_wei text not null,
        chain_id integer not null,
        company_address text not null references users(address),
        created_by text not null references users(address),
        created_at timestamptz not null default now()
      );

      create table if not exists reports (
        id text primary key,
        bounty_address text not null references bounties(address),
        author_address text not null references users(address),
        title text not null,
        description text not null,
        poc text not null,
        report_hash text not null,
        report_id_on_chain bigint,
        tx_hash text,
        status text not null,
        created_at timestamptz not null default now()
      );

      create table if not exists report_files (
        id bigserial primary key,
        report_id text not null references reports(id) on delete cascade,
        file_name text not null,
        mime_type text not null,
        sha256 text not null,
        storage_path text not null
      );

      create table if not exists disputes (
        id text primary key,
        dispute_id_on_chain bigint not null,
        bounty_address text not null,
        report_id_on_chain bigint not null,
        hunter_address text not null,
        result text,
        status text not null,
        votes_cast integer not null default 0,
        created_at timestamptz not null default now(),
        finalized_at timestamptz
      );

      create table if not exists arbitrator_votes (
        id bigserial primary key,
        dispute_id text not null references disputes(id) on delete cascade,
        arbitrator_address text not null,
        vote_result text not null,
        created_at timestamptz not null default now(),
        unique (dispute_id, arbitrator_address)
      );

      create table if not exists contract_events (
        id bigserial primary key,
        contract_address text not null,
        event_name text not null,
        block_number bigint not null,
        tx_hash text not null,
        payload jsonb not null,
        created_at timestamptz not null default now(),
        unique (contract_address, tx_hash, event_name)
      );

      create table if not exists contract_sync_state (
        contract_address text primary key,
        last_block bigint not null default 0
      );

      drop table if exists sessions;

      create table if not exists auth_nonces (
        address text primary key,
        nonce text not null,
        message text not null,
        expires_at timestamptz not null
      );

      create table if not exists auth_sessions (
        token_hash text primary key,
        address text not null,
        created_at timestamptz not null default now(),
        expires_at timestamptz not null,
        revoked_at timestamptz
      );

      create index if not exists auth_sessions_address_idx on auth_sessions (address);

      alter table users add column if not exists alias text;
      alter table bounties add column if not exists out_of_scope text not null default '';
    `,
  },
  {
    id: "002_v2_contracts",
    sql: `
      drop table if exists arbitrator_votes;
      drop table if exists disputes;
      drop table if exists report_files;
      drop table if exists reports;
      drop table if exists bounties;
      drop table if exists contract_events;
      drop table if exists contract_sync_state;

      alter table users drop column if exists role;
      alter table users drop column if exists company_approved;

      create table indexer_state (
        id integer primary key default 1 check (id = 1),
        last_block bigint not null,
        status text not null default 'ok',
        error text,
        updated_at timestamptz not null default now()
      );

      create table chain_events (
        tx_hash text not null,
        log_index integer not null,
        block_number bigint not null,
        contract text not null,
        event_name text not null,
        args jsonb not null,
        created_at timestamptz not null default now(),
        primary key (tx_hash, log_index)
      );

      create table contract_owners (
        contract text primary key,
        owner text not null
      );

      create table registry_params (
        id integer primary key default 1 check (id = 1),
        stake_bps integer not null,
        dispute_window integer not null,
        arbitrator text
      );

      create table manager_params (
        id integer primary key default 1 check (id = 1),
        dispute_fee numeric not null,
        voting_period integer not null,
        min_panel integer not null
      );

      create table companies (
        address text primary key,
        approved boolean not null
      );

      create table arbitrators (
        address text primary key,
        since_seq bigint not null,
        removed_seq bigint not null default 0
      );

      create table bounties (
        bounty_id bigint primary key,
        company text not null,
        arbitrator text not null,
        metadata_hash text not null,
        reward numeric not null,
        dispute_fee numeric not null,
        stake_bps integer not null,
        dispute_window integer not null,
        escrow numeric not null default 0,
        reserved numeric not null default 0,
        created_block bigint not null,
        created_tx text not null
      );

      create index bounties_company_idx on bounties (company);

      create table reports (
        report_id bigint primary key,
        bounty_id bigint not null,
        hunter text not null,
        commitment text not null unique,
        stake numeric not null,
        status text not null,
        rounds integer not null default 0,
        dispute_deadline timestamptz,
        dispute_id bigint,
        tx_hash text not null
      );

      create index reports_bounty_idx on reports (bounty_id);
      create index reports_hunter_idx on reports (hunter);

      create table disputes (
        dispute_id bigint primary key,
        report_id bigint not null,
        hunter text not null,
        company text not null,
        evidence_hash text not null,
        opened_seq bigint not null,
        eligible integer not null,
        quorum integer not null,
        deadline timestamptz not null,
        upheld integer not null default 0,
        dismissed integer not null default 0,
        ruling text not null default 'NONE',
        pot numeric not null
      );

      create index disputes_report_idx on disputes (report_id);

      create table dispute_votes (
        dispute_id bigint not null,
        arbitrator text not null,
        upheld boolean not null,
        fee_claimed boolean not null default false,
        primary key (dispute_id, arbitrator)
      );

      create table credits (
        contract text not null,
        account text not null,
        amount numeric not null default 0,
        primary key (contract, account)
      );

      create table bounty_metadata (
        metadata_hash text primary key,
        company text not null,
        title text not null,
        description text not null,
        out_of_scope text not null default '',
        reward numeric not null,
        created_at timestamptz not null default now()
      );

      create table report_contents (
        commitment text primary key,
        bounty_id bigint not null,
        author text not null,
        title text not null,
        description text not null,
        poc text not null,
        content_hash text not null,
        created_at timestamptz not null default now()
      );

      create index report_contents_author_idx on report_contents (author);

      create table report_files (
        id bigserial primary key,
        commitment text not null references report_contents(commitment) on delete cascade,
        file_name text not null,
        mime_type text not null,
        sha256 text not null,
        storage_path text not null
      );

      create table reject_reasons (
        reason_hash text primary key,
        report_id bigint not null,
        body text not null,
        created_at timestamptz not null default now()
      );

      create table dispute_evidence (
        evidence_hash text primary key,
        report_id bigint not null,
        author text not null,
        body text not null,
        created_at timestamptz not null default now()
      );
    `,
  },
  {
    id: "003_response_deadline_and_treasury",
    sql: `
      alter table bounties add column response_window integer not null default 0;
      alter table reports add column response_deadline timestamptz;

      create table treasury (
        id integer primary key default 1 check (id = 1),
        amount numeric not null default 0
      );
    `,
  },
];
