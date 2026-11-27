-- Fase 9: tutorial (SPEC §17). Cada persona lo ve solo una vez: se apunta en su perfil, así que no
-- vuelve a salir en otro móvil. Empieza vacío también para quien ya usaba la app, que lo verá una vez.

alter table public.profiles add column tutorial_seen_at timestamptz;

-- Lo apunta la propia persona, como el resto de sus ajustes.
grant update (tutorial_seen_at) on public.profiles to authenticated;
