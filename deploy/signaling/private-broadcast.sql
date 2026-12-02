-- Optional experiment on an approved Supabase project. Grant this marker only
-- in server-managed app_metadata of the dedicated signaling user.
create policy showbase_receive_rtc_answer
on realtime.messages for select to authenticated
using (
  extension = 'broadcast'
  and (select auth.jwt() -> 'app_metadata' ->> 'showbase_signaling') = 'answer-gateway'
  and (select realtime.topic()) like 'showbase:answer:%'
);

create policy showbase_publish_rtc_answer
on realtime.messages for insert to authenticated
with check (
  extension = 'broadcast'
  and (select auth.jwt() -> 'app_metadata' ->> 'showbase_signaling') = 'answer-gateway'
  and (select realtime.topic()) like 'showbase:answer:%'
);
