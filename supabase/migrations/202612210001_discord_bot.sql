begin;
create schema discord_bot;
revoke all on schema discord_bot from public, anon, authenticated;
grant usage on schema discord_bot to service_role;

-- One aggregate per guild and domain. Features and construction stay atomic.
create table discord_bot.documents (
  guild_id text not null check (guild_id ~ '^[0-9]{5,25}$'),
  domain text not null check (domain in ('guild-setups','guild-profiles','guild-templates','maintenance',
    'temp-voice','youtube-subscriptions','social-posts','welcome-banners','home')),
  payload jsonb,
  revision bigint not null default 1,
  primary key (guild_id, domain)
);
create table discord_bot.actions (
  id bigint generated always as identity primary key,
  happened_at timestamptz not null default now(),
  actor text not null, guild_id text not null, action text not null
);
alter table discord_bot.documents enable row level security;
alter table discord_bot.actions enable row level security;
revoke all on all tables in schema discord_bot from public, anon, authenticated;
grant select,insert,update on discord_bot.documents to service_role;
grant insert,select on discord_bot.actions to service_role;

-- Invoker rights only. No PostgREST exposure of the private schema.
create function public.zl_bot_read() returns jsonb language sql stable security invoker
set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(d)), '[]'::jsonb) from discord_bot.documents d
$$;

create function public.zl_bot_write(g text, k text, v jsonb, expected bigint, who text)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare next_revision bigint;
begin
  if expected = 0 then
    insert into discord_bot.documents(guild_id,domain,payload) values(g,k,v)
      on conflict do nothing returning revision into next_revision;
  else
    update discord_bot.documents set payload = v, revision = revision + 1
      where guild_id = g and domain = k and revision = expected returning revision into next_revision;
  end if;
  if next_revision is null then raise exception 'Revision conflict' using errcode='40001'; end if;
  insert into discord_bot.actions(actor,guild_id,action) values(who,g,k || case when v is null then '.remove' else '.save' end);
  return next_revision;
end $$;

create function public.zl_bot_log(g text, who text, op text) returns void language sql security invoker
set search_path = '' as $$
  insert into discord_bot.actions(actor,guild_id,action) values(who,g,left(op,100))
$$;
revoke execute on function public.zl_bot_read(), public.zl_bot_write(text,text,jsonb,bigint,text), public.zl_bot_log(text,text,text) from public,anon,authenticated;
grant execute on function public.zl_bot_read(), public.zl_bot_write(text,text,jsonb,bigint,text), public.zl_bot_log(text,text,text) to service_role;

insert into storage.buckets(id,name,public,file_size_limit)
values ('zl-discord-private','zl-discord-private',false,8388608);
commit;
