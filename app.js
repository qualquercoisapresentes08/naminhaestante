/* ==========================================================================
   NA MINHA ESTANTE - MULTI-USUÁRIO + MONETIZAÇÃO GLOBAL + OPEN LIBRARY
   ========================================================================== */

const PLATFORM_AMAZON_TAG = 'qualquercoi05-20';
const DEFAULT_SUPABASE_URL = 'https://mumlpwouvzqeqlfbibpi.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_mLzmCf4JY9TlpJTuJG5TBA_AALiuuka';
// Lista global de @handles suspensos pela plataforma (moderação de nível plataforma)
const PLATFORM_BANNED_HANDLES = [];

const STORAGE_KEY = 'nme_state_v1';
const AUTH_KEY = 'nme_auth_v1';
const VISITOR_KEY = 'nme_visitor_v1';
const VISITOR_FOLLOWING_KEY = 'nme_visitor_following_v1';
const VISITOR_COMMENTS_KEY = 'nme_visitor_comments_v1';
const THEME_KEY = 'nme_theme_v1';
const DEMO_USER_ID = 'demo_leitoracriativa';
const DEMO_PASSWORD_HASH = '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92';

const SUPABASE_SCHEMA_SQL = `-- ==========================================================================
-- NA MINHA ESTANTE - SCHEMA MULTI-USUÁRIO & COMUNIDADE GLOBAL (SUPABASE)
-- Execute este script completo no SQL Editor do seu projeto no Supabase
-- ==========================================================================

-- 1. Perfis Públicos dos Criadores (compatível com UUID do Auth e IDs locais migrados)
create table if not exists public.profile_settings (
  id text primary key,
  email text default '',
  username text not null unique,
  name text not null,
  bio text default '',
  avatar_url text default '',
  instagram_url text default '',
  clubs jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.profile_settings add column if not exists email text default '';

-- Migração automática idempotente caso existam tabelas antigas com colunas uuid / políticas antigas
do $$
declare
  pol record;
  con record;
begin
  for pol in
    select policyname, tablename
    from pg_policies
    where schemaname = 'public'
      and tablename in ('profile_settings', 'books', 'comments')
  loop
    execute format('drop policy if exists %I on public.%I', pol.policyname, pol.tablename);
  end loop;

  for con in
    select conname, conrelid::regclass as tbl
    from pg_constraint
    where contype = 'f'
      and conrelid in (
        to_regclass('public.profile_settings'),
        to_regclass('public.books')
      )
  loop
    execute format('alter table %s drop constraint if exists %I', con.tbl, con.conname);
  end loop;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'books' and column_name = 'user_id' and data_type = 'uuid'
  ) then
    alter table public.books alter column user_id drop default;
    alter table public.books alter column user_id type text using user_id::text;
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profile_settings' and column_name = 'id' and data_type = 'uuid'
  ) then
    alter table public.profile_settings alter column id drop default;
    alter table public.profile_settings alter column id type text using id::text;
  end if;
end $$;

-- 2. Acervo de Livros das Prateleiras (vinculado ao perfil em profile_settings)
create table if not exists public.books (
  id text primary key,
  user_id text not null references public.profile_settings(id) on delete cascade,
  title text not null,
  author text not null,
  cover_url text default '',
  shelf text not null check (shelf in ('reading', 'read', 'wishlist')),
  rating integer not null default 0 check (rating >= 0 and rating <= 5),
  progress integer not null default 0 check (progress >= 0 and progress <= 100),
  synopsis text default '',
  review text default '',
  isbn text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'books_user_id_fkey'
      and conrelid = to_regclass('public.books')
  ) then
    alter table public.books
      add constraint books_user_id_fkey
      foreign key (user_id) references public.profile_settings(id) on delete cascade not valid;
  end if;
end $$;

-- 3. Comentários de Visitantes nos Livros
create table if not exists public.comments (
  id text primary key,
  book_id text not null references public.books(id) on delete cascade,
  author_name text not null,
  author_handle text default '',
  text text not null,
  rating integer not null default 0 check (rating >= 0 and rating <= 5),
  created_at timestamptz not null default now()
);

create index if not exists idx_profile_settings_username on public.profile_settings(username);
create index if not exists idx_profile_settings_email on public.profile_settings(email);
create index if not exists idx_books_user_id on public.books(user_id);
create index if not exists idx_books_shelf on public.books(shelf);
create index if not exists idx_comments_book_id on public.comments(book_id);

-- ==========================================================================
-- POLÍTICAS DE SEGURANÇA (ROW LEVEL SECURITY - RLS) E VIEW PÚBLICA (LGPD)
-- ==========================================================================
alter table public.profile_settings enable row level security;
alter table public.books enable row level security;
alter table public.comments enable row level security;

create or replace function public.strip_private_club_meta(raw_clubs jsonb)
returns jsonb
language sql
immutable
as $$
  select coalesce(
    (
      select jsonb_agg(
        case
          when jsonb_typeof(elem) = 'object' and elem->>'_meta' = 'nme_account_meta'
            then elem - 'passwordHash'
          else elem
        end
      )
      from jsonb_array_elements(
        case
          when raw_clubs is not null and jsonb_typeof(raw_clubs) = 'array' then raw_clubs
          else '[]'::jsonb
        end
      ) as elem
    ),
    '[]'::jsonb
  );
$$;

drop view if exists public.public_profiles;
create view public.public_profiles as
select
  id,
  username,
  name,
  bio,
  avatar_url,
  instagram_url,
  public.strip_private_club_meta(clubs) as clubs,
  updated_at
from public.profile_settings;

-- Leitura pública apenas na View public_profiles (sem email) e escrita restrita ao dono autenticado
drop policy if exists "Public read profile_settings" on public.profile_settings;
drop policy if exists "Community insert profile_settings" on public.profile_settings;
drop policy if exists "Community update profile_settings" on public.profile_settings;
drop policy if exists "Community delete profile_settings" on public.profile_settings;
drop policy if exists "owner_select_own_profile" on public.profile_settings;
create policy "owner_select_own_profile"
  on public.profile_settings for select
  to authenticated
  using (auth.uid()::text = id::text);

drop policy if exists "owner_insert_profiles" on public.profile_settings;
create policy "owner_insert_profiles"
  on public.profile_settings for insert
  to authenticated
  with check (auth.uid()::text = id::text);

drop policy if exists "owner_update_profiles" on public.profile_settings;
create policy "owner_update_profiles"
  on public.profile_settings for update
  to authenticated
  using (auth.uid()::text = id::text)
  with check (auth.uid()::text = id::text);

drop policy if exists "Public read books" on public.books;
create policy "Public read books"
  on public.books for select
  using (true);

drop policy if exists "Community insert books" on public.books;
drop policy if exists "Community update books" on public.books;
drop policy if exists "Community delete books" on public.books;
drop policy if exists "owner_insert_books" on public.books;
create policy "owner_insert_books"
  on public.books for insert
  to authenticated
  with check (auth.uid()::text = user_id::text);

drop policy if exists "owner_update_books" on public.books;
create policy "owner_update_books"
  on public.books for update
  to authenticated
  using (auth.uid()::text = user_id::text)
  with check (auth.uid()::text = user_id::text);

drop policy if exists "owner_delete_books" on public.books;
create policy "owner_delete_books"
  on public.books for delete
  to authenticated
  using (auth.uid()::text = user_id::text);

drop policy if exists "Public read comments" on public.comments;
create policy "Public read comments"
  on public.comments for select
  using (true);

drop policy if exists "Public insert comments" on public.comments;
drop policy if exists "authenticated_insert_comments" on public.comments;
create policy "authenticated_insert_comments"
  on public.comments for insert
  to authenticated
  with check (auth.uid() is not null);

drop policy if exists "Public delete comments" on public.comments;
drop policy if exists "owner_delete_comments" on public.comments;
create policy "owner_delete_comments"
  on public.comments for delete
  to authenticated
  using (
    exists (
      select 1 from public.books b
      where b.id = comments.book_id
      and b.user_id::text = auth.uid()::text
    )
  );

revoke all on table public.profile_settings from anon;
revoke all on table public.books from anon;
revoke all on table public.comments from anon;
grant usage on schema public to anon, authenticated;
grant select on public.public_profiles to anon, authenticated;
grant select, insert, update on table public.profile_settings to authenticated;
grant select on table public.books to anon;
grant select, insert, update, delete on table public.books to authenticated;
grant select on table public.comments to anon;
grant select, insert, delete on table public.comments to authenticated;
`;

// Estado global da aplicação
let appState = null;
let authSession = null; // { userId, email, username, accessToken, refreshToken, mode: 'local' | 'supabase' }
let currentMainView = 'public'; // 'public' | 'admin'
let currentAdminTab = 'add'; // 'add' | 'catalog' | 'life' | 'profile' | 'database'
let currentShelfFilter = 'all'; // 'all' | 'reading' | 'read' | 'wishlist' | 'life'
let publicSearchTerm = '';
const PRESET_LIFE_CATALOG_VERSION = '20261130s1';
const PRESET_LIFE_CATALOG_FILES = {
  mona_vasco: 'data/acervo-mona_vasco.json'
};
const presetLifeCatalogCache = {};
const presetLifeCatalogPending = {};
const presetLifeCoversHydrated = {};
let currentLifeGenre = 'all';
let lifeSearchTerm = '';
let lifeVisibleLimit = 60;
let platformSearchTerm = '';
let platformSearchScope = 'all'; // 'all' | 'users' | 'books' | 'topics'
let activeModalBookId = null;
let lastBookSearchResults = [];
let lastPlatformExternalQuery = '';
let lastPlatformExternalResults = [];
let platformExternalLoading = false;
let platformExternalError = '';
let pendingBookToImport = null;
let lastFormCoverGallery = [];
let pendingAdminAfterAuth = false;
let toastTimeout = null;
let profileHighlightTimeout = null;

const verifiedCoverCache = new Map();
const goodreadsCoverCache = new Map();
const pendingBookHeals = new Map();
let goodreadsConsecutiveFailures = 0;

/* ==========================================================================
   DADOS INICIAIS DE DEMONSTRAÇÃO (SEED DATA)
   ========================================================================== */
const SEED_ISBN_COVERS = {
  '9786555871784': 'https://is1-ssl.mzstatic.com/image/thumb/Publication114/v4/f4/e6/1e/f4e61e78-e45d-cd21-940b-88538e3557ea/1033041482.jpg/600x900bb.jpg',
  '9786558380542': 'https://is1-ssl.mzstatic.com/image/thumb/Publication125/v4/32/bf/7d/32bf7d8a-1eae-7834-3852-ac987fbb60ad/1034605913.jpg/600x900bb.jpg',
  '9786580309313': 'https://is1-ssl.mzstatic.com/image/thumb/Publication211/v4/81/4a/22/814a22dd-f22f-e45f-e709-d7e24e85aedc/1029530605.jpg/600x900bb.jpg',
  '9788584391509': 'https://is1-ssl.mzstatic.com/image/thumb/Publication123/v4/13/4a/55/134a559d-fa8a-e916-bb53-3c382c610b29/1029791603.jpg/600x900bb.jpg',
  '9788556510150': 'https://is1-ssl.mzstatic.com/image/thumb/Publication126/v4/6a/1d/bc/6a1dbcc9-d58d-39e1-98e0-bda583685050/1018741239.jpg/600x900bb.jpg',
  '9788535924084': 'https://is1-ssl.mzstatic.com/image/thumb/Publication69/v4/01/91/e0/0191e033-526a-ae19-7e46-b77a393e1339/1013938640.jpg/600x900bb.jpg',
  '9788508171279': 'https://covers.openlibrary.org/b/isbn/9788508171279-L.jpg?default=false',
  '9788501012074': 'https://is1-ssl.mzstatic.com/image/thumb/Publication211/v4/26/a9/35/26a935f7-cebd-0457-967b-ef0e73a5b1e1/1046126189.jpg/600x900bb.jpg',
  '9788576573135': 'https://is1-ssl.mzstatic.com/image/thumb/Publication116/v4/b0/db/ea/b0dbea13-e38e-1bc7-6374-0892900b5df2/1011641444.jpg/600x900bb.jpg',
  '9788576570660': 'https://is1-ssl.mzstatic.com/image/thumb/Publication112/v4/e4/1f/c1/e41fc107-c9d5-3178-9038-25201bb9dfdb/1011450937.jpg/600x900bb.jpg',
  '9788501116437': 'https://is1-ssl.mzstatic.com/image/thumb/Publication124/v4/28/72/a4/2872a4c6-ae79-63dd-ffc3-8064898ce97e/1028032744.jpg/600x900bb.jpg',
  '9788501117847': 'https://is1-ssl.mzstatic.com/image/thumb/Publication114/v4/31/04/66/31046671-1d53-eef3-6dd0-a6db859220d3/1031034141.jpg/600x900bb.jpg'
};

function createDemoAccount() {
  const now = new Date().toISOString();
  return {
    userId: DEMO_USER_ID,
    email: 'demo@naminhaestante.app',
    password: '',
    passwordHash: DEMO_PASSWORD_HASH,
    profile: {
      name: 'Clara Mendes',
      username: 'leitoracriativa',
      bio: 'Criadora literária & apaixonada por ficção contemporânea, thrillers psicológicos e literatura brasileira. Todos os meus livros e indicações em um só lugar.',
      avatarUrl: 'https://images.unsplash.com/photo-1544717305-2782549b5136?auto=format&fit=crop&w=300&q=80',
      instagramUrl: 'https://instagram.com/leitoracriativa',
      readingSetup: 'kindle_paperwhite',
      following: ['marileituras', 'biaentrepaginas']
    },
    clubs: [
      { id: 'club_1', emoji: '📦', name: 'Clube Intrínsecos', meta: 'Assinatura Mensal' },
      { id: 'club_2', emoji: '💜', name: 'Leia Mulheres', meta: 'Encontro Coletivo' },
      { id: 'club_3', emoji: '🔪', name: 'Clube do Thriller', meta: 'Suspense & Mistério' }
    ],
    books: [
      {
        id: 'book_tudo_e_rio',
        title: 'Tudo é Rio',
        author: 'Carla Madeira',
        coverUrl: SEED_ISBN_COVERS['9786555871784'],
        shelf: 'reading',
        rating: 0,
        progress: 68,
        superIndico: true,
        synopsis: 'Com uma narrativa madura, precisa e ao mesmo tempo delicada e poética, Carla Madeira costura a história de Dalva e Venâncio, um casal cuja vida é transformada por uma perda trágica e pela chegada de Lucy, a mulher mais desejada da cidade.',
        review: 'Estou em 68% e completamente impactada pela escrita poética da Carla Madeira. Cada capítulo parece um soco bonito e visceral — leitura obrigatória do nosso clube este mês.',
        isbn: '9786555871784',
        createdAt: now
      },
      {
        id: 'book_biblioteca_meia_noite',
        title: 'A Biblioteca da Meia-Noite',
        author: 'Matt Haig',
        coverUrl: SEED_ISBN_COVERS['9786558380542'],
        shelf: 'read',
        rating: 5,
        progress: 100,
        synopsis: 'Entre a vida e a morte existe uma biblioteca com infinitos livros. Cada livro oferece a oportunidade de experimentar outra vida que Nora Seed poderia ter vivido se tivesse tomado decisões diferentes.',
        review: 'Um abraço literário sobre arrependimentos, escolhas e segundas chances. Li em um fim de semana e virou indicação fixa para quem está passando por fases de transição.',
        isbn: '9786558380542',
        createdAt: now
      },
      {
        id: 'book_torto_arado',
        title: 'Torto Arado',
        author: 'Itamar Vieira Junior',
        coverUrl: SEED_ISBN_COVERS['9786580309313'],
        shelf: 'read',
        rating: 5,
        progress: 100,
        synopsis: 'Nas profundezas do sertão baiano, as irmãs Bibiana e Belonísia encontram uma antiga faca na mala da avó e um acidente sela seus destinos para sempre, entrelaçando ancestralidade, terra e resistência.',
        review: 'Obra-prima absoluta da literatura brasileira contemporânea. A força de Bibiana, Belonísia e Santa Rita Pescadeira fica ecoando por semanas depois da última página.',
        isbn: '9786580309313',
        createdAt: now
      },
      {
        id: 'book_evelyn_hugo',
        title: 'Os Sete Maridos de Evelyn Hugo',
        author: 'Taylor Jenkins Reid',
        coverUrl: SEED_ISBN_COVERS['9788584391509'],
        shelf: 'read',
        rating: 4,
        progress: 100,
        synopsis: 'Aos 79 anos, a lendária estrela de Hollywood Evelyn Hugo decide finalmente contar toda a verdade sobre sua vida glamourosa e escandalosa, escolhendo uma jornalista desconhecida para ouvir sua história.',
        review: 'Envolvente do início ao fim, com cara de filme clássico de Hollywood e reviravoltas emocionantes. Impossível largar depois dos primeiros capítulos!',
        isbn: '9788584391509',
        createdAt: now
      },
      {
        id: 'book_tres_corpos',
        title: 'O Problema dos Três Corpos',
        author: 'Cixin Liu',
        coverUrl: SEED_ISBN_COVERS['9788556510150'],
        shelf: 'wishlist',
        rating: 0,
        progress: 0,
        synopsis: 'Durante a Revolução Cultural Chinesa, um projeto militar secreto envia sinais ao espaço e estabelece contato com uma civilização alienígena à beira da destruição.',
        review: 'Na minha lista de próximas leituras de ficção científica — quero terminar antes da próxima temporada da série!',
        isbn: '9788556510150',
        createdAt: now
      },
      {
        id: 'book_cabeca_do_santo',
        title: 'A Cabeça do Santo',
        author: 'Socorro Acioli',
        coverUrl: SEED_ISBN_COVERS['9788535924084'],
        shelf: 'wishlist',
        rating: 0,
        progress: 0,
        synopsis: 'Samuel caminha até o Ceará para cumprir o último pedido da mãe e acaba encontrando abrigo dentro da cabeça oca e gigantesca de uma estátua inacabada de Santo Antônio, onde passa a ouvir preces de amor.',
        review: 'Super indicado pelas meninas do Clube Leia Mulheres. Mal posso esperar para começar!',
        isbn: '9788535924084',
        createdAt: now
      }
    ]
  };
}

function createDefaultCommunityAccounts() {
  const now = new Date().toISOString();

  const marianaAccount = {
    userId: 'demo_marileituras',
    email: 'mariana@naminhaestante.app',
    password: '',
    passwordHash: DEMO_PASSWORD_HASH,
    profile: {
      name: 'Mariana Costa',
      username: 'marileituras',
      bio: 'Apaixonada por literatura brasileira, poesia e clubes de leitura coletivos. Sempre com um livro nacional na bolsa.',
      avatarUrl: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=300&q=80',
      instagramUrl: 'https://instagram.com/marileituras',
      readingSetup: 'physical_and_kindle',
      following: ['leitoracriativa', 'lucas.books']
    },
    clubs: [
      { id: 'club_mari_1', emoji: '💜', name: 'Leia Mulheres', meta: 'Encontro Coletivo' },
      { id: 'club_mari_2', emoji: '🇧🇷', name: 'Brasil em Páginas', meta: 'Literatura Brasileira' }
    ],
    books: [
      {
        id: 'book_mari_torto_arado',
        title: 'Torto Arado',
        author: 'Itamar Vieira Junior',
        coverUrl: SEED_ISBN_COVERS['9786580309313'],
        shelf: 'reading',
        rating: 0,
        progress: 54,
        synopsis: 'Nas profundezas do sertão baiano, as irmãs Bibiana e Belonísia encontram uma antiga faca na mala da avó e um acidente sela seus destinos para sempre.',
        review: 'Relendo para o debate de Literatura Brasileira deste mês no clube. Cada releitura revela novos detalhes sobre memória e ancestralidade.',
        isbn: '9786580309313',
        createdAt: now
      },
      {
        id: 'book_mari_quarto_despejo',
        title: 'Quarto de Despejo',
        author: 'Carolina Maria de Jesus',
        coverUrl: SEED_ISBN_COVERS['9788508171279'],
        shelf: 'read',
        rating: 5,
        progress: 100,
        superIndico: true,
        synopsis: 'O diário real de Carolina Maria de Jesus retratando com lucidez, poesia e força a rotina na favela do Canindé, em São Paulo, na década de 1950.',
        review: 'Clássico indispensável da literatura brasileira. Leitura forte, poética e necessária para todo leitor.',
        isbn: '9788508171279',
        createdAt: now
      },
      {
        id: 'book_mari_vidas_secas',
        title: 'Vidas Secas',
        author: 'Graciliano Ramos',
        coverUrl: SEED_ISBN_COVERS['9788501012074'],
        shelf: 'wishlist',
        rating: 0,
        progress: 0,
        synopsis: 'A saga de Fabiano, Sinhá Vitória, os dois meninos e a cadela Baleia enfrentando a aridez do sertão nordestino.',
        review: 'Próxima leitura do projeto de clássicos da literatura brasileira.',
        isbn: '9788501012074',
        createdAt: now
      }
    ]
  };

  const lucasAccount = {
    userId: 'demo_lucasbooks',
    email: 'lucas@naminhaestante.app',
    password: '',
    passwordHash: DEMO_PASSWORD_HASH,
    profile: {
      name: 'Lucas Almeida',
      username: 'lucas.books',
      bio: 'Leitor voraz de ficção científica, fantasia épica e não-ficção. Resenhas diretas ao ponto e indicações semanais.',
      avatarUrl: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=300&q=80',
      instagramUrl: 'https://instagram.com/lucas.books',
      readingSetup: 'kindle_unlimited',
      following: ['leitoracriativa', 'marileituras']
    },
    clubs: [
      { id: 'club_lucas_1', emoji: '🚀', name: 'Sci-Fi Brasil', meta: 'Ficção Científica' },
      { id: 'club_lucas_2', emoji: '📦', name: 'Clube Intrínsecos', meta: 'Assinatura Mensal' }
    ],
    books: [
      {
        id: 'book_lucas_duna',
        title: 'Duna',
        author: 'Frank Herbert',
        coverUrl: SEED_ISBN_COVERS['9788576573135'],
        shelf: 'reading',
        rating: 0,
        progress: 75,
        superIndico: true,
        synopsis: 'Em Arrakis, o planeta desértico que guarda a especiaria mais valiosa do universo, Paul Atreides assume seu destino entre intrigas políticas e profecias.',
        review: 'Construção de mundo absurda! A mistura de ecologia, política e ficção científica continua atual décadas depois.',
        isbn: '9788576573135',
        createdAt: now
      },
      {
        id: 'book_lucas_tres_corpos',
        title: 'O Problema dos Três Corpos',
        author: 'Cixin Liu',
        coverUrl: SEED_ISBN_COVERS['9788556510150'],
        shelf: 'read',
        rating: 5,
        progress: 100,
        synopsis: 'Um projeto militar secreto envia sinais ao espaço e estabelece contato com uma civilização alienígena à beira da destruição.',
        review: 'Ficção científica hard de altíssimo nível. Te faz questionar física, humanidade e futuro do começo ao fim.',
        isbn: '9788556510150',
        createdAt: now
      },
      {
        id: 'book_lucas_fundacao',
        title: 'Fundação',
        author: 'Isaac Asimov',
        coverUrl: SEED_ISBN_COVERS['9788576570660'],
        shelf: 'wishlist',
        rating: 0,
        progress: 0,
        synopsis: 'O matemático Hari Seldon prevê a queda do Império Galáctico e cria uma fundação para preservar o conhecimento humano.',
        review: 'Na fila para a maratona de ficção científica clássica.',
        isbn: '9788576570660',
        createdAt: now
      }
    ]
  };

  const beatrizAccount = {
    userId: 'demo_biaentrepaginas',
    email: 'bia@naminhaestante.app',
    password: '',
    passwordHash: DEMO_PASSWORD_HASH,
    profile: {
      name: 'Beatriz Souza',
      username: 'biaentrepaginas',
      bio: 'Curadora de romances históricos, suspense policial e thrillers psicológicos de tirar o fôlego.',
      avatarUrl: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=300&q=80',
      instagramUrl: 'https://instagram.com/biaentrepaginas',
      readingSetup: 'audible',
      following: ['leitoracriativa', 'marileituras']
    },
    clubs: [
      { id: 'club_bia_1', emoji: '🔪', name: 'Clube do Thriller', meta: 'Suspense & Mistério' },
      { id: 'club_bia_2', emoji: '🕵️', name: 'Mistério & Café', meta: 'Suspense Policial' }
    ],
    books: [
      {
        id: 'book_bia_paciente',
        title: 'A Paciente Silenciosa',
        author: 'Alex Michaelides',
        coverUrl: SEED_ISBN_COVERS['9788501116437'],
        shelf: 'reading',
        rating: 0,
        progress: 45,
        superIndico: true,
        synopsis: 'Alicia Berenson atira cinco vezes no rosto do marido e nunca mais pronuncia uma única palavra. Um psicoterapeuta fica obcecado em fazê-la falar.',
        review: 'Suspense psicológico viciante! Cada sessão de terapia traz uma pista nova e deixa impossível largar antes de dormir.',
        isbn: '9788501116437',
        createdAt: now
      },
      {
        id: 'book_bia_evelyn_hugo',
        title: 'Os Sete Maridos de Evelyn Hugo',
        author: 'Taylor Jenkins Reid',
        coverUrl: SEED_ISBN_COVERS['9788584391509'],
        shelf: 'read',
        rating: 5,
        progress: 100,
        synopsis: 'Aos 79 anos, Evelyn Hugo decide revelar todos os segredos de sua carreira e de seus sete casamentos em Hollywood.',
        review: 'Favorito absoluto! Drama, segredos e personagens inesquecíveis do primeiro ao último capítulo.',
        isbn: '9788584391509',
        createdAt: now
      },
      {
        id: 'book_bia_verity',
        title: 'Verity',
        author: 'Colleen Hoover',
        coverUrl: SEED_ISBN_COVERS['9788501117847'],
        shelf: 'wishlist',
        rating: 0,
        progress: 0,
        synopsis: 'Lowen Ashleigh é contratada para concluir a série de livros de uma famosa autora incapacitada, mas descobre um manuscrito perturbador.',
        review: 'Próximo thriller na lista do Clube do Thriller.',
        isbn: '9788501117847',
        createdAt: now
      }
    ]
  };

  return [createDemoAccount(), marianaAccount, lucasAccount, beatrizAccount];
}

function mergeDefaultCommunityAccounts(accounts = []) {
  const list = Array.isArray(accounts) ? [...accounts] : [];
  const seen = new Set(list.map((a) => normalizeUsername(a.profile?.username)));
  for (const communityAcc of createDefaultCommunityAccounts()) {
    const slug = normalizeUsername(communityAcc.profile?.username);
    if (slug && !seen.has(slug)) {
      list.push(communityAcc);
      seen.add(slug);
    }
  }
  return list;
}

function createSeedState() {
  const communityAccounts = createDefaultCommunityAccounts();
  const demo = communityAccounts[0];
  return {
    accounts: communityAccounts,
    activePublicUsername: demo.profile.username,
    profile: { ...demo.profile },
    clubs: demo.clubs.map((c) => ({ ...c })),
    books: demo.books.map((b) => ({ ...b })),
    comments: [
      {
        id: 'cmt_1',
        bookId: 'book_tudo_e_rio',
        authorName: 'Mariana Costa',
        authorHandle: '@marileituras',
        text: 'Essa escrita da Carla Madeira é arrebatadora! Prepara o coração para o final.',
        rating: 5,
        createdAt: new Date(Date.now() - 86400000 * 2).toISOString()
      },
      {
        id: 'cmt_2',
        bookId: 'book_biblioteca_meia_noite',
        authorName: 'Lucas Almeida',
        authorHandle: '@lucas.books',
        text: 'Comprei pelo seu link na semana passada e devorei em 3 dias. Favorito do ano!',
        rating: 5,
        createdAt: new Date(Date.now() - 86400000 * 5).toISOString()
      },
      {
        id: 'cmt_3',
        bookId: 'book_torto_arado',
        authorName: 'Beatriz Souza',
        authorHandle: '@biaentrepaginas',
        text: 'Um dos livros mais necessários do Brasil. A sua resenha resume perfeitamente!',
        rating: 5,
        createdAt: new Date(Date.now() - 86400000 * 9).toISOString()
      }
    ],
    supabase: {
      url: DEFAULT_SUPABASE_URL,
      anonKey: DEFAULT_SUPABASE_ANON_KEY
    }
  };
}

/* ==========================================================================
   UTILITÁRIOS DE SEGURANÇA, CAPAS & LINKS DE AFILIADO AMAZON
   ========================================================================== */
function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(rawUrl, fallback = '') {
  const val = String(rawUrl || '').trim();
  if (!val) return fallback;
  if (/^https?:\/\//i.test(val) || /^data:image\//i.test(val)) {
    return val;
  }
  if (/^[\w.-]+\.[a-z]{2,}/i.test(val)) {
    return `https://${val}`;
  }
  return fallback;
}

const BLOCKED_SECURITY_DOMAINS = [
  'z-lib.org', 'z-lib.gs', 'z-lib.io', 'z-lib.id', 'zlib.pub', '1lib.sk', 'singlelogin.re', 'singlelogin.se',
  'annas-archive.org', 'annas-archive.gs', 'annas-archive.se', 'libgen.is', 'libgen.rs', 'libgen.li',
  'pdfdrive.com', 'docero.com.br', 'docero.tips', 'lelivros.love', 'elivros.love', 'elivros.site',
  'baixarlivros.com', 'baixelivros.com.br', 'livrosgratis.com.br', 'epubgratis.com', 'epublibre.org',
  'oceanofpdf.com', 'pdfcoffee.com', 'kupdf.net', 'vdoc.pub',
  'mega.nz', 'mega.co.nz', 'mediafire.com', '4shared.com', 'drive.google.com', 'dropbox.com',
  'anonfiles.com', 'gofile.io', 'wetransfer.com', 'sendspace.com', 'terabox.com', 'pixeldrain.com',
  'bit.ly', 'tinyurl.com', 'cutt.ly', 'is.gd', 'rb.gy', 'rebrand.ly', 'shorturl.at', 'tiny.cc',
  'encurtador.com.br', 'adf.ly', 'ouo.io', 't.co', 't.me', 'telegram.me', 'telegram.dog'
];

const ALLOWED_CLUB_DOMAINS = [
  'instagram.com', 'skoob.com.br', 'goodreads.com', 'youtube.com', 'youtu.be',
  'spotify.com', 'substack.com', 'medium.com', 'discord.gg', 'discord.com',
  'chat.whatsapp.com', 'tiktok.com', 'threads.net', 'x.com', 'twitter.com',
  'amazon.com.br', 'naminhaestante.com.br', 'naminhaestante.vercel.app', 'naminhaestante.app'
];

const DANGEROUS_FILE_EXT_RE = /\.(pdf|epub|mobi|azw3|exe|apk|msi|bat|cmd|sh|scr|zip|rar|7z|torrent)(\?|#|$)/i;

function getHostnameWithoutWww(hostname) {
  return String(hostname || '').trim().toLowerCase().replace(/^www\./, '');
}

function matchesDomainList(hostname, list) {
  const clean = getHostnameWithoutWww(hostname);
  if (!clean) return false;
  return list.some((d) => clean === d || clean.endsWith(`.${d}`));
}

function normalizeCandidateHttpUrl(rawUrl) {
  const val = String(rawUrl || '').trim();
  if (!val) return '';
  if (/^(javascript|data|vbscript|file):/i.test(val)) return '';
  if (/^https?:\/\//i.test(val)) return val;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$|\?|#)/i.test(val)) {
    return `https://${val}`;
  }
  return '';
}

function safeExternalHttpUrl(rawUrl) {
  const candidate = normalizeCandidateHttpUrl(rawUrl);
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (DANGEROUS_FILE_EXT_RE.test(parsed.pathname + parsed.search)) return '';
    if (matchesDomainList(parsed.hostname, BLOCKED_SECURITY_DOMAINS)) return '';
    return parsed.href;
  } catch (_) {
    return '';
  }
}

function safeInstagramUrl(rawUrl) {
  const val = String(rawUrl || '').trim();
  if (!val) return '';
  if (/^@[a-z0-9._]{1,30}$/i.test(val)) {
    return `https://instagram.com/${val.replace(/^@+/, '').toLowerCase()}`;
  }
  if (/^[a-z0-9._]{1,30}$/i.test(val) && !/\.(com|br|org|net|io|gg|me|ly|nz|co|app|dev|xyz|site|online)$/i.test(val)) {
    return `https://instagram.com/${val.toLowerCase()}`;
  }
  const candidate = normalizeCandidateHttpUrl(val);
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (getHostnameWithoutWww(parsed.hostname) !== 'instagram.com') return '';
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/') return '';
    return `https://instagram.com${cleanPath}`;
  } catch (_) {
    return '';
  }
}

function looksLikeUrlText(str) {
  const s = String(str || '').trim();
  if (!s) return false;
  if (/https?:\/\//i.test(s) || /^www\./i.test(s)) return true;
  return /(?:^|\s)(?:www\.|[a-z0-9-]{2,}\.(?:com(?:\.br)?|org(?:\.br)?|net(?:\.br)?|br|io|gg|me|ly|nz|co|app|dev|xyz|tv|be|pub|info|site|online|club|top|pw|cc))(?:[/?#:\s]|$)/i.test(s);
}

function safeClubLinkUrl(rawMeta) {
  const safeHref = safeExternalHttpUrl(rawMeta);
  if (!safeHref) return '';
  try {
    const parsed = new URL(safeHref);
    return matchesDomainList(parsed.hostname, ALLOWED_CLUB_DOMAINS) ? parsed.href : '';
  } catch (_) {
    return '';
  }
}

const ALLOWED_CLUB_CHECKOUT_DOMAINS = [
  'apoia.se', 'catarse.me', 'kiwify.com.br', 'hotmart.com', 'buy.stripe.com',
  'mercadopago.com.br', 'mpago.la', 'pag.ae', 'sympla.com.br',
  'wa.me', 'chat.whatsapp.com', 'forms.gle', 'docs.google.com',
  'instagram.com', 'naminhaestante.com.br', 'naminhaestante.vercel.app'
];

function safeClubCheckoutUrl(rawUrl) {
  const safeHref = safeExternalHttpUrl(rawUrl);
  if (!safeHref) return '';
  try {
    const parsed = new URL(safeHref);
    return matchesDomainList(parsed.hostname, ALLOWED_CLUB_CHECKOUT_DOMAINS) ? parsed.href : '';
  } catch (_) {
    return '';
  }
}

function findProhibitedContentReason(text, { blockAnyUrl = false } = {}) {
  const val = String(text || '').trim();
  if (!val) return '';

  const norm = val
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const lower = val.toLowerCase();
  if (BLOCKED_SECURITY_DOMAINS.some((d) => lower.includes(d) || norm.includes(d))) {
    return 'Domínio não permitido por nossa política antipirataria e de segurança.';
  }

  if (/\b(z-?lib|annas[\s-]?archive|libgen|pdfdrive|docero|lelivros|elivros|oceanofpdf|baixelivros|baixarlivros)\b/i.test(norm)) {
    return 'Referências a sites de pirataria não são permitidas na plataforma.';
  }

  if (
    /\b(baixar|baixe|download|pegar|conseguir)\b.{0,28}\b(pdf|epub|mobi|azw3|livro gratis|ebook gratis)\b/i.test(norm) ||
    /\b(pdf|epub|mobi|azw3)\b.{0,24}\b(gratis|gratuito|free|drive|mega|telegram|torrent)\b/i.test(norm)
  ) {
    return 'Divulgação de download gratuito ou pirataria de livros não é permitida.';
  }

  if (blockAnyUrl && looksLikeUrlText(val)) {
    return 'Links externos não são permitidos em comentários para proteger a comunidade.';
  }

  return '';
}

function generateId(prefix = 'id') {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return `${prefix}_${window.crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function sha256HexFallback(inputStr) {
  const bytes = new TextEncoder().encode(String(inputStr ?? ''));
  const words = [];
  for (let i = 0; i < bytes.length; i++) {
    words[i >> 2] = (words[i >> 2] || 0) | (bytes[i] << (24 - (i % 4) * 8));
  }
  const bitLen = bytes.length * 8;
  words[bitLen >> 5] = (words[bitLen >> 5] || 0) | (0x80 << (24 - (bitLen % 32)));
  words[(((bitLen + 64) >> 9) << 4) + 15] = bitLen;

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  let H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const rotr = (n, x) => (x >>> n) | (x << (32 - n));
  const w = new Array(64);

  for (let i = 0; i < words.length; i += 16) {
    let [a, b, c, d, e, f, g, h] = H;
    for (let j = 0; j < 64; j++) {
      if (j < 16) {
        w[j] = words[i + j] | 0;
      } else {
        const s0 = rotr(7, w[j - 15]) ^ rotr(18, w[j - 15]) ^ (w[j - 15] >>> 3);
        const s1 = rotr(17, w[j - 2]) ^ rotr(19, w[j - 2]) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + K[j] + w[j]) | 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + temp1) | 0;
      d = c; c = b; b = a; a = (temp1 + temp2) | 0;
    }
    H = [
      (H[0] + a) | 0, (H[1] + b) | 0, (H[2] + c) | 0, (H[3] + d) | 0,
      (H[4] + e) | 0, (H[5] + f) | 0, (H[6] + g) | 0, (H[7] + h) | 0
    ];
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

async function hashPasswordSha256(plainText) {
  const value = String(plainText ?? '');
  if (window.crypto && window.crypto.subtle && typeof window.TextEncoder === 'function') {
    try {
      const encoded = new TextEncoder().encode(value);
      const digest = await window.crypto.subtle.digest('SHA-256', encoded);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch (_) {}
  }
  return sha256HexFallback(value);
}

async function verifyAccountPassword(plainPassword, localAcc = null, remoteMeta = null) {
  const inputHash = await hashPasswordSha256(plainPassword);
  const storedHash = String(remoteMeta?.passwordHash || localAcc?.passwordHash || '').trim();
  if (storedHash) {
    return inputHash === storedHash;
  }
  if (localAcc && localAcc.password) {
    return localAcc.password === plainPassword;
  }
  return false;
}

function buildFallbackCoverDataUri(title, author) {
  const shortTitle = escapeHtml((title || 'Sem Título').slice(0, 42));
  const shortAuthor = escapeHtml((author || 'Autor desconhecido').slice(0, 28));
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="320" height="480" viewBox="0 0 320 480">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#8F391A"/>
          <stop offset="55%" stop-color="#C85A32"/>
          <stop offset="100%" stop-color="#D97706"/>
        </linearGradient>
      </defs>
      <rect width="320" height="480" fill="url(#g)"/>
      <rect x="18" y="0" width="6" height="480" fill="rgba(255,255,255,0.22)"/>
      <rect x="34" y="34" width="252" height="412" rx="8" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>
      <text x="160" y="190" text-anchor="middle" fill="#FFFBF2" font-family="Georgia, serif" font-size="22" font-weight="bold">
        <tspan x="160" dy="0">${shortTitle.slice(0, 20)}</tspan>
        <tspan x="160" dy="28">${shortTitle.slice(20, 42)}</tspan>
      </text>
      <text x="160" y="320" text-anchor="middle" fill="rgba(255,251,242,0.85)" font-family="sans-serif" font-size="14">${shortAuthor}</text>
      <text x="160" y="420" text-anchor="middle" fill="rgba(255,251,242,0.65)" font-family="sans-serif" font-size="11" letter-spacing="2">NA MINHA ESTANTE</text>
    </svg>
  `.trim();
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function cleanIsbn(raw) {
  const str = String(raw || '').trim().toUpperCase();
  if (!str) return '';
  const stripped = str.replace(/ISBN(?:-?1[03])?:?/gi, '').replace(/[\s-]/g, '');
  if (/^\d{13}$/.test(stripped) || /^\d{9}[0-9X]$/.test(stripped)) {
    return stripped;
  }
  const match = str.match(/(?:97[89][\d\s-]{10,16}|\b\d[\d\s-]{8,14}[0-9X]\b)/i);
  if (match) {
    const candidate = match[0].replace(/[\s-]/g, '').toUpperCase();
    if (/^\d{13}$/.test(candidate) || /^\d{9}[0-9X]$/.test(candidate)) {
      return candidate;
    }
  }
  return '';
}

function isbn13ToIsbn10(isbn13) {
  const clean = cleanIsbn(isbn13);
  if (clean.length === 10) return clean;
  if (clean.length !== 13 || !clean.startsWith('978')) return '';
  const body = clean.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(body[i]) * (10 - i);
  }
  const rem = (11 - (sum % 11)) % 11;
  const check = rem === 10 ? 'X' : String(rem);
  return `${body}${check}`;
}

function isbn10ToIsbn13(isbn10) {
  const clean = cleanIsbn(isbn10);
  if (clean.length === 13) return clean;
  if (clean.length !== 10) return '';
  const base = `978${clean.slice(0, 9)}`;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(base[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return `${base}${check}`;
}

function parseAmazonInput(input) {
  const trimmed = String(input || '').trim();
  const empty = {
    isAmazonUrl: false,
    asin: '',
    isbn10: '',
    isbn13: '',
    slugQuery: ''
  };
  if (!trimmed) return empty;

  const amazonUrlRegex = /(?:^https?:\/\/(?:www\.|smile\.)?(?:amazon\.[a-z.]+|a\.co|amzn\.to|amzn\.eu)\b|^(?:www\.)?amazon\.com(?:\.br)?\/)/i;
  const isAmazonUrl = amazonUrlRegex.test(trimmed);

  let asin = '';
  let slugQuery = '';

  if (isAmazonUrl) {
    const normalizedUrl = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsedUrl = new URL(normalizedUrl);
      const path = parsedUrl.pathname || '';
      const asinMatch = path.match(/\/(?:dp|gp\/product|gp\/aw\/d|product|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:[/?&#]|$)/i);
      if (asinMatch) {
        asin = asinMatch[1].toUpperCase();
        const beforeDp = path.slice(0, asinMatch.index).split('/').filter(Boolean);
        const lastSegment = beforeDp[beforeDp.length - 1] || '';
        if (lastSegment && !/^(?:dp|gp|product|s|b|ref)$/i.test(lastSegment)) {
          let decoded = lastSegment;
          try {
            decoded = decodeURIComponent(lastSegment);
          } catch (_) {}
          slugQuery = decoded
            .replace(/[-_+]+/g, ' ')
            .replace(/\b(?:ebook|kindle|capa\s+comum|capa\s+dura|edicao|edição)\b/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        }
      }

      if (!asin) {
        const paramAsin = parsedUrl.searchParams.get('asin') || parsedUrl.searchParams.get('ASIN');
        if (paramAsin && /^[A-Z0-9]{10}$/i.test(paramAsin.trim())) {
          asin = paramAsin.trim().toUpperCase();
        }
      }

      if (!slugQuery) {
        const qParam = parsedUrl.searchParams.get('k') || parsedUrl.searchParams.get('keywords') || '';
        if (qParam) {
          slugQuery = qParam.replace(/\+/g, ' ').replace(/\s+/g, ' ').trim();
        }
      }
    } catch (_) {
      const fallbackMatch = trimmed.match(/\/(?:dp|gp\/product|product)\/([A-Z0-9]{10})/i);
      if (fallbackMatch) {
        asin = fallbackMatch[1].toUpperCase();
      }
    }
  } else if (/^[A-Z0-9]{10}$/i.test(trimmed)) {
    asin = trimmed.toUpperCase();
  }

  const candidateIsbn = cleanIsbn(asin || trimmed);
  let isbn10 = '';
  let isbn13 = '';

  if (candidateIsbn.length === 13) {
    isbn13 = candidateIsbn;
    isbn10 = isbn13ToIsbn10(candidateIsbn);
    if (!asin && isbn10) asin = isbn10;
  } else if (candidateIsbn.length === 10) {
    isbn10 = candidateIsbn;
    isbn13 = isbn10ToIsbn13(candidateIsbn);
    if (!asin) asin = isbn10;
  }

  return {
    isAmazonUrl,
    asin,
    isbn10,
    isbn13,
    slugQuery
  };
}

function buildAmazonDirectCoverCandidates(isbnOrAsin) {
  const raw = String(isbnOrAsin || '').trim().toUpperCase();
  if (!raw) return [];

  const asins = new Set();
  const clean = cleanIsbn(raw);
  if (clean.length === 13) {
    const converted = isbn13ToIsbn10(clean);
    if (converted) asins.add(converted);
  } else if (clean.length === 10) {
    asins.add(clean);
  } else if (/^[A-Z0-9]{10}$/.test(raw)) {
    asins.add(raw);
  }

  const candidates = [];
  for (const asin of asins) {
    candidates.push(`https://images-na.ssl-images-amazon.com/images/P/${encodeURIComponent(asin)}.01._SCLZZZZZZZ_.jpg`);
    candidates.push(`https://m.media-amazon.com/images/P/${encodeURIComponent(asin)}.01.LZZZZZZZ.jpg`);
  }
  return candidates;
}

function normalizeCoverCandidateUrl(url) {
  let clean = safeUrl(url, '');
  if (!clean) return '';
  if (/^data:image\//i.test(clean)) return clean;

  clean = clean.replace(/^http:\/\//i, 'https://');
  if (/books\.google\./i.test(clean)) {
    clean = clean.replace(/&edge=curl/gi, '');
  }
  if (/covers\.openlibrary\.org\/b\//i.test(clean) && !/[?&]default=/i.test(clean)) {
    clean += (clean.includes('?') ? '&' : '?') + 'default=false';
  }
  return clean;
}

function stripHtmlTags(html) {
  if (!html) return '';
  try {
    const doc = new DOMParser().parseFromString(String(html), 'text/html');
    return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
  } catch (_) {
    return String(html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
}

async function fetchJsonWithTimeout(url, timeoutMs = 6500) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function probeImageUrl(url, timeoutMs = 3500) {
  const normalized = normalizeCoverCandidateUrl(url);
  if (!normalized) return Promise.resolve(null);
  if (normalized.startsWith('data:image/')) return Promise.resolve(normalized);

  if (verifiedCoverCache.has(normalized)) {
    return verifiedCoverCache.get(normalized);
  }

  const promise = new Promise((resolve) => {
    const img = new Image();
    let settled = false;

    const finish = (result, isTimeout = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      if (isTimeout) {
        verifiedCoverCache.delete(normalized);
      }
      resolve(result);
    };

    const timer = setTimeout(() => finish(null, true), timeoutMs);

    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      if (img.naturalWidth > 35 && img.naturalHeight > 35) {
        finish(normalized);
      } else {
        finish(null);
      }
    };
    img.onerror = () => finish(null);
    img.src = normalized;
  });

  verifiedCoverCache.set(normalized, promise);
  return promise;
}

async function pickFirstValidCover(urls = [], timeoutMs = 3500) {
  const slice = (Array.isArray(urls) ? urls : []).filter(Boolean).slice(0, 6);
  if (slice.length === 0) return '';
  const results = await Promise.all(slice.map((u) => probeImageUrl(u, timeoutMs)));
  return results.find(Boolean) || '';
}

function classifyCoverSource(url) {
  const u = String(url || '').toLowerCase();
  if (/media-amazon\.com|ssl-images-amazon\.com|gr-assets\.com/.test(u)) return 'Amazon CDN';
  if (/mzstatic\.com/.test(u)) return 'Amazon / Apple Books BR';
  if (/books\.google\./.test(u)) return 'Google Books';
  if (/covers\.openlibrary\.org/.test(u)) return 'Open Library';
  return 'Editora / Web';
}

function buildOrderedCoverCandidates(book = {}, extra = {}) {
  const buckets = {
    amazonCdn: [],
    goodreadsByIsbn: [],
    brazilianHd: [],
    goodreadsByTitle: [],
    googleHd: [],
    openLibrary: [],
    other: []
  };

  const addToBucket = (bucketName, rawUrl) => {
    const norm = normalizeCoverCandidateUrl(rawUrl);
    if (!norm || norm.startsWith('data:image/')) return;
    if (!buckets[bucketName].includes(norm)) {
      buckets[bucketName].push(norm);
    }
  };

  const categorizeAndAdd = (rawUrl) => {
    const norm = normalizeCoverCandidateUrl(rawUrl);
    if (!norm || norm.startsWith('data:image/')) return;
    const lower = norm.toLowerCase();
    if (/media-amazon\.com|ssl-images-amazon\.com|gr-assets\.com/.test(lower)) {
      addToBucket('amazonCdn', norm);
    } else if (/mzstatic\.com/.test(lower)) {
      addToBucket('brazilianHd', norm);
    } else if (/books\.google\./.test(lower)) {
      addToBucket('googleHd', norm);
    } else if (/covers\.openlibrary\.org/.test(lower)) {
      addToBucket('openLibrary', norm);
    } else {
      addToBucket('other', norm);
    }
  };

  const isbnClean = cleanIsbn(book.isbn);
  if (book.asin) {
    buildAmazonDirectCoverCandidates(book.asin).forEach((u) => addToBucket('amazonCdn', u));
  }
  if (isbnClean) {
    buildAmazonDirectCoverCandidates(isbnClean).forEach((u) => addToBucket('amazonCdn', u));
  }

  if (extra.goodreadsByIsbn) {
    addToBucket('goodreadsByIsbn', extra.goodreadsByIsbn);
  }
  if (extra.goodreadsByTitle) {
    addToBucket('goodreadsByTitle', extra.goodreadsByTitle);
  }

  const extraList = Array.isArray(extra.candidates) ? extra.candidates : [];
  const bookCandidates = Array.isArray(book.coverCandidates) ? book.coverCandidates : [];
  for (const url of [...bookCandidates, ...extraList, book.thumbnail, book.coverUrl]) {
    if (url) categorizeAndAdd(url);
  }

  if (isbnClean) {
    addToBucket('openLibrary', `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(isbnClean)}-L.jpg?default=false`);
  }

  const ordered = [];
  const seen = new Set();
  for (const list of [
    buckets.amazonCdn,
    buckets.goodreadsByIsbn,
    buckets.brazilianHd,
    buckets.other,
    buckets.goodreadsByTitle,
    buckets.googleHd,
    buckets.openLibrary
  ]) {
    for (const url of list) {
      if (!seen.has(url)) {
        seen.add(url);
        ordered.push(url);
      }
    }
  }
  return ordered;
}

function renderBookCoverImgAttrs(book = {}, idAttr = '') {
  const safeId = escapeHtml(book.id || '');
  const safeTitle = escapeHtml(book.title || 'Sem título');
  const safeAuthor = escapeHtml(book.author || 'Autor desconhecido');
  const safeIsbn = escapeHtml(book.isbn || '');
  const idHtml = idAttr ? `id="${escapeHtml(idAttr)}" ` : '';
  return `${idHtml}data-book-id="${safeId}" data-book-title="${safeTitle}" data-book-author="${safeAuthor}" data-book-isbn="${safeIsbn}" onload="handleBookCoverLoad(this)" onerror="handleBookCoverError(this)"`;
}

async function resolveBestCoverForBook({ title = '', author = '', isbn = '', asin = '', coverCandidates = [], thumbnail = '', coverUrl = '', skipExternalLookup = false } = {}) {
  const clean = cleanIsbn(isbn);

  // 1. Se já existem candidatos não-OpenLibrary (ex: resultado de busca multi-fonte), valida em paralelo de imediato
  const preExistingNonOl = buildOrderedCoverCandidates({
    title,
    author,
    isbn: clean,
    asin,
    coverCandidates,
    thumbnail,
    coverUrl
  }).filter((u) => !/covers\.openlibrary\.org/i.test(u));

  const hasTrustedHdInput = [...(Array.isArray(coverCandidates) ? coverCandidates : []), thumbnail, coverUrl]
    .filter(Boolean)
    .some((u) => !/covers\.openlibrary\.org/i.test(u));

  if (hasTrustedHdInput && preExistingNonOl.length > 0) {
    const immediateValid = await pickFirstValidCover(preExistingNonOl, 2200);
    if (immediateValid) return immediateValid;
  }

  // 2. Consulta rápida: Amazon CDN direta + Apple Books BR em paralelo
  const extraAppleCandidates = [];
  if (!skipExternalLookup && title && title !== 'Sem título') {
    const searchQ = [title, author && author !== 'Autor desconhecido' ? author : ''].filter(Boolean).join(' ');
    try {
      const items = await searchAppleBooksBR(searchQ);
      const titleNorm = normalizeSearchText(title).split(':')[0].trim();
      const authorParts = normalizeSearchText(author).split(',')[0].trim().split(/\s+/).filter(Boolean);
      const authorSurname = authorParts[authorParts.length - 1] || '';
      const matched = items.find((it) => {
        const itTitle = normalizeSearchText(it.title);
        const itAuthor = normalizeSearchText(it.author);
        const titleOk = titleNorm && itTitle.includes(titleNorm);
        if (!titleOk) return false;
        if (!authorSurname || authorSurname === 'desconhecido') return true;
        return itAuthor.includes(authorSurname);
      });
      if (matched && Array.isArray(matched.coverCandidates)) {
        extraAppleCandidates.push(...matched.coverCandidates);
      }
    } catch (_) {}
  }

  const primaryOrdered = buildOrderedCoverCandidates(
    { title, author, isbn: clean, asin, coverCandidates, thumbnail, coverUrl },
    { candidates: extraAppleCandidates }
  );
  const primaryNonOl = primaryOrdered.filter((u) => !/covers\.openlibrary\.org/i.test(u));
  if (primaryNonOl.length > 0) {
    const validPrimary = await pickFirstValidCover(primaryNonOl, 2200);
    if (validPrimary) return validPrimary;
  }

  // 3. Fallback adicional (Goodreads-Amazon com circuit-breaker + Google Books + Open Library)
  if (!skipExternalLookup && (clean || (title && title !== 'Sem título'))) {
    const q = clean ? `isbn:${clean}` : [title, author && author !== 'Autor desconhecido' ? author : ''].filter(Boolean).join(' ');
    const [grRes, gbRes, olRes] = await Promise.allSettled([
      fetchGoodreadsAmazonCover({ title, author, isbn: clean }),
      searchGoogleBooks(q),
      searchOpenLibrary(clean || q)
    ]);

    const extraFallback = [];
    if (grRes.status === 'fulfilled' && grRes.value) {
      extraFallback.push(grRes.value);
    }
    for (const res of [gbRes, olRes]) {
      if (res.status === 'fulfilled' && Array.isArray(res.value) && res.value[0]) {
        const first = res.value[0];
        if (Array.isArray(first.coverCandidates)) extraFallback.push(...first.coverCandidates);
        if (first.thumbnail) extraFallback.push(first.thumbnail);
      }
    }

    const combinedFallback = buildOrderedCoverCandidates(
      { title, author, isbn: clean, asin, coverCandidates, thumbnail, coverUrl },
      { candidates: extraFallback }
    ).filter((u) => !primaryNonOl.includes(u));

    const validFallback = await pickFirstValidCover(combinedFallback, 2200);
    if (validFallback) return validFallback;
  }

  // Último recurso: Open Library da lista inicial
  const olOnly = primaryOrdered.filter((u) => /covers\.openlibrary\.org/i.test(u));
  if (olOnly.length > 0) {
    const validOl = await pickFirstValidCover(olOnly, 2200);
    if (validOl) return validOl;
  }

  return '';
}

async function resolveCoverGalleryForBook({ title = '', author = '', isbn = '', asin = '' } = {}) {
  const clean = cleanIsbn(isbn);
  const queryText = [title, author && author !== 'Autor desconhecido' ? author : ''].filter(Boolean).join(' ').trim();
  if (!clean && !asin && !queryText) return [];

  const tasks = [];
  if (clean) tasks.push(fetchGoodreadsAmazonCoverByIsbn(clean));
  if (title && title !== 'Sem título') tasks.push(fetchGoodreadsAmazonCoverByTitle(title, author));
  if (clean) tasks.push(searchBrasilApiIsbn(clean));
  if (queryText || clean) {
    tasks.push(searchAppleBooksBR(queryText || clean));
    tasks.push(searchGoogleBooks(clean ? `isbn:${clean}` : queryText));
    tasks.push(searchOpenLibrary(clean || queryText));
  }

  const settled = await Promise.allSettled(tasks);
  const rawUrls = [];

  if (asin) rawUrls.push(...buildAmazonDirectCoverCandidates(asin));
  if (clean) rawUrls.push(...buildAmazonDirectCoverCandidates(clean));

  for (const res of settled) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    if (typeof res.value === 'string') {
      rawUrls.push(res.value);
    } else if (Array.isArray(res.value)) {
      for (const item of res.value.slice(0, 4)) {
        if (Array.isArray(item.coverCandidates)) rawUrls.push(...item.coverCandidates);
        if (item.thumbnail) rawUrls.push(item.thumbnail);
      }
    }
  }

  if (clean) {
    rawUrls.push(`https://covers.openlibrary.org/b/isbn/${encodeURIComponent(clean)}-L.jpg?default=false`);
  }

  const uniqueUrls = [];
  const seen = new Set();
  for (const u of rawUrls) {
    const norm = normalizeCoverCandidateUrl(u);
    if (norm && !norm.startsWith('data:image/') && !seen.has(norm)) {
      seen.add(norm);
      uniqueUrls.push(norm);
    }
  }

  const probed = await Promise.all(
    uniqueUrls.slice(0, 14).map(async (url) => {
      const valid = await probeImageUrl(url);
      return valid ? { url: valid, source: classifyCoverSource(valid) } : null;
    })
  );

  const gallery = [];
  const verifiedSeen = new Set();
  for (const entry of probed) {
    if (entry && !verifiedSeen.has(entry.url)) {
      verifiedSeen.add(entry.url);
      gallery.push(entry);
    }
  }
  return gallery;
}

function updateBookCoverInStateAndDom(bookId, title, author, isbn, resolvedUrl) {
  if (!resolvedUrl || !appState) return false;
  const cleanTargetIsbn = cleanIsbn(isbn);
  const normTitle = normalizeSearchText(title);
  const normAuthor = normalizeSearchText(author);

  const isSameBook = (b) => {
    if (!b) return false;
    if (bookId && b.id === bookId) return true;
    const bIsbn = cleanIsbn(b.isbn);
    if (cleanTargetIsbn && bIsbn && cleanTargetIsbn === bIsbn) return true;
    if (normTitle && normalizeSearchText(b.title) === normTitle) {
      if (!normAuthor || normAuthor === 'autor desconhecido' || normalizeSearchText(b.author) === normAuthor) {
        return true;
      }
    }
    return false;
  };

  let changed = false;
  if (Array.isArray(appState.books)) {
    for (const b of appState.books) {
      if (isSameBook(b) && b.coverUrl !== resolvedUrl) {
        b.coverUrl = resolvedUrl;
        changed = true;
      }
    }
  }
  if (Array.isArray(appState.accounts)) {
    for (const acc of appState.accounts) {
      if (!Array.isArray(acc.books)) continue;
      for (const b of acc.books) {
        if (isSameBook(b) && b.coverUrl !== resolvedUrl) {
          b.coverUrl = resolvedUrl;
          changed = true;
        }
      }
    }
  }

  if (changed) {
    saveState();
  }

  document.querySelectorAll('img[data-book-id]').forEach((imgEl) => {
    const elId = imgEl.dataset.bookId || '';
    const elIsbn = cleanIsbn(imgEl.dataset.bookIsbn || '');
    const elTitle = normalizeSearchText(imgEl.dataset.bookTitle || '');
    const matches =
      (bookId && elId === bookId) ||
      (cleanTargetIsbn && elIsbn && elIsbn === cleanTargetIsbn) ||
      (normTitle && elTitle === normTitle);
    if (matches && imgEl.src !== resolvedUrl) {
      imgEl.dataset.fallbackApplied = '1';
      imgEl.dataset.healingApplied = '1';
      imgEl.src = resolvedUrl;
    }
  });

  return changed;
}

function healBookCover({ bookId = '', title = '', author = '', isbn = '' } = {}) {
  const cleanTargetIsbn = cleanIsbn(isbn);
  const key = cleanTargetIsbn || `${normalizeSearchText(title)}::${normalizeSearchText(author)}` || bookId;
  if (!key) return Promise.resolve('');

  if (pendingBookHeals.has(key)) {
    return pendingBookHeals.get(key);
  }

  const promise = resolveBestCoverForBook({ title, author, isbn: cleanTargetIsbn })
    .then((resolvedUrl) => {
      if (resolvedUrl) {
        updateBookCoverInStateAndDom(bookId, title, author, cleanTargetIsbn, resolvedUrl);
      }
      return resolvedUrl;
    })
    .catch(() => '')
    .finally(() => {
      pendingBookHeals.delete(key);
    });

  pendingBookHeals.set(key, promise);
  return promise;
}

async function healAllShelfCoversInBackground() {
  if (!appState) return;
  const candidates = [];
  const seenKeys = new Set();

  const collectBook = (b) => {
    if (!b) return;
    const rawCover = String(b.coverUrl || '').trim();
    const needsHeal = !rawCover || /covers\.openlibrary\.org/i.test(rawCover) || /images\/P\//i.test(rawCover);
    if (!needsHeal) return;

    const cleanTargetIsbn = cleanIsbn(b.isbn);
    const key = cleanTargetIsbn || `${normalizeSearchText(b.title)}::${normalizeSearchText(b.author)}` || b.id;
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push(b);
  };

  (appState.books || []).forEach(collectBook);
  (appState.accounts || []).forEach((acc) => {
    (acc.books || []).forEach(collectBook);
  });

  if (candidates.length === 0) return;

  const concurrency = 3;
  let cursor = 0;

  async function worker() {
    while (cursor < candidates.length) {
      const idx = cursor++;
      const book = candidates[idx];
      try {
        const rawCover = String(book.coverUrl || '').trim();
        if (rawCover && /[?&]default=false\b/i.test(rawCover)) {
          const alreadyValid = await probeImageUrl(rawCover, 2200);
          if (alreadyValid) continue;
        }
        await healBookCover({
          bookId: book.id,
          title: book.title,
          author: book.author,
          isbn: book.isbn || ''
        });
      } catch (_) {}
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker()));
}

window.handleBookCoverLoad = function (img, bookId = '', title = '', author = '', isbn = '') {
  if (!img || !img.src || img.src.startsWith('data:image/')) return;
  if (img.naturalWidth <= 20 || img.naturalHeight <= 20) {
    handleBookCoverError(
      img,
      title || img.dataset.bookTitle || '',
      author || img.dataset.bookAuthor || '',
      bookId || img.dataset.bookId || '',
      isbn || img.dataset.bookIsbn || ''
    );
  }
};

window.handleBookCoverError = function (img, title = '', author = '', bookId = '', isbn = '') {
  if (!img) return;
  const resolvedTitle = title || img.dataset.bookTitle || '';
  const resolvedAuthor = author || img.dataset.bookAuthor || '';
  const resolvedBookId = bookId || img.dataset.bookId || '';
  const resolvedIsbn = isbn || img.dataset.bookIsbn || '';

  if (img.dataset.fallbackApplied !== '1') {
    img.dataset.fallbackApplied = '1';
    img.src = buildFallbackCoverDataUri(resolvedTitle, resolvedAuthor);
  }

  if (img.dataset.healingApplied === '1') return;
  img.dataset.healingApplied = '1';

  if ((!resolvedTitle || resolvedTitle === 'Sem título') && !resolvedIsbn) return;

  healBookCover({
    bookId: resolvedBookId,
    title: resolvedTitle,
    author: resolvedAuthor,
    isbn: resolvedIsbn
  }).then((resolvedUrl) => {
    if (!resolvedUrl) return;
    if (img.isConnected && (!resolvedBookId || img.dataset.bookId === resolvedBookId)) {
      img.src = resolvedUrl;
    }
  });
};

const EDITORIAL_AVATAR_PALETTES = [
  ['#6D1D3A', '#9A2E52', '#F6D6A6', '#FFF8F1'],
  ['#0F4C3A', '#19725A', '#FDE68A', '#F4FFF9'],
  ['#162C5B', '#254A8E', '#FCD34D', '#F5F8FF'],
  ['#4A1D5E', '#73318D', '#F9D89C', '#FCF7FF'],
  ['#9E3C1E', '#C85A32', '#FDE68A', '#FFF8F3'],
  ['#7C4D0C', '#B47717', '#FEF3C7', '#FFFDF5'],
  ['#3F4F21', '#5E7432', '#FDE68A', '#FAFCF4'],
  ['#2D2A6E', '#4945A3', '#FCD34D', '#F6F6FF'],
  ['#432818', '#6F452B', '#F3D5B5', '#FFF9F3'],
  ['#0D4A55', '#157484', '#FDE68A', '#F2FCFE'],
  ['#7F1D1D', '#B93838', '#FECACA', '#FFF5F5'],
  ['#1F242D', '#363E4D', '#F59E0B', '#F9FAFB']
];

function hashStringDeterministic(str) {
  const s = String(str || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function extractAvatarInitials(name, username = '') {
  const raw = String(name || username || 'NM')
    .replace(/&/g, ' ')
    .replace(/[_.-]+/g, ' ')
    .trim();
  const stop = new Set(['de', 'da', 'do', 'dos', 'das', 'e']);
  const tokens = raw.split(/\s+/).filter(Boolean);
  const meaningful = tokens.filter((t) => !stop.has(t.toLowerCase()));
  const pool = meaningful.length > 0 ? meaningful : tokens;
  if (pool.length >= 2) {
    return `${pool[0][0] || ''}${pool[1][0] || ''}`.toUpperCase();
  }
  if (pool.length === 1) {
    return pool[0].slice(0, 2).toUpperCase() || 'NM';
  }
  return 'NM';
}

function buildCreativeAvatarDataUri(name, username = '', { compact = false } = {}) {
  const cleanSlug = normalizeUsername(username || '');
  const seedKey = cleanSlug || normalizeSearchText(name || '') || 'leitor';
  const hash = hashStringDeterministic(seedKey);
  const palette = EDITORIAL_AVATAR_PALETTES[hash % EDITORIAL_AVATAR_PALETTES.length];
  const patternIdx = Math.floor(hash / EDITORIAL_AVATAR_PALETTES.length) % 6;
  const [bg1, bg2, accent, textCol] = palette;

  const initials = escapeHtml(extractAvatarInitials(name, cleanSlug));
  const rawBadge = cleanSlug ? `@${cleanSlug}` : String(name || '').trim();
  const shortBadge = rawBadge.length > 14 ? `${rawBadge.slice(0, 13)}…` : rawBadge;
  const safeBadge = escapeHtml(shortBadge);
  const gradId = `av_g_${hash.toString(36)}`;

  let ornamentSvg = '';
  switch (patternIdx) {
    case 0:
      ornamentSvg = `
        <circle cx="100" cy="100" r="88" fill="none" stroke="${accent}" stroke-width="2" stroke-opacity="0.48"/>
        <circle cx="100" cy="100" r="78" fill="none" stroke="${accent}" stroke-width="1.2" stroke-dasharray="4 5" stroke-opacity="0.38"/>`;
      break;
    case 1:
      ornamentSvg = `
        <path d="M 24 148 Q 100 18 176 148" fill="none" stroke="${accent}" stroke-width="2.5" stroke-opacity="0.36"/>
        <polygon points="100,18 104,28 114,28 106,34 109,44 100,38 91,44 94,34 86,28 96,28" fill="${accent}" fill-opacity="0.65"/>`;
      break;
    case 2:
      ornamentSvg = `
        <rect x="26" y="18" width="4" height="164" rx="2" fill="${accent}" fill-opacity="0.24"/>
        <rect x="35" y="18" width="2" height="164" rx="1" fill="${accent}" fill-opacity="0.18"/>
        <rect x="170" y="18" width="4" height="164" rx="2" fill="${accent}" fill-opacity="0.24"/>`;
      break;
    case 3:
      ornamentSvg = `
        <rect x="44" y="44" width="112" height="112" rx="12" transform="rotate(45 100 100)" fill="none" stroke="${accent}" stroke-width="2" stroke-opacity="0.32"/>
        <circle cx="100" cy="22" r="3" fill="${accent}" fill-opacity="0.55"/>`;
      break;
    case 4:
      ornamentSvg = `
        <circle cx="38" cy="48" r="3" fill="${accent}" fill-opacity="0.65"/>
        <circle cx="162" cy="54" r="2.5" fill="${accent}" fill-opacity="0.55"/>
        <circle cx="152" cy="144" r="3" fill="${accent}" fill-opacity="0.45"/>
        <path d="M 38 48 Q 100 22 162 54" fill="none" stroke="${accent}" stroke-width="1.3" stroke-opacity="0.28"/>`;
      break;
    default:
      ornamentSvg = `
        <circle cx="100" cy="100" r="84" fill="none" stroke="${accent}" stroke-width="2.2" stroke-dasharray="2 7" stroke-linecap="round" stroke-opacity="0.5"/>
        <rect x="78" y="24" width="44" height="3" rx="1.5" fill="${accent}" fill-opacity="0.55"/>`;
      break;
  }

  const labelPillSvg = !compact && safeBadge
    ? `<rect x="34" y="148" width="132" height="24" rx="12" fill="#000000" fill-opacity="0.22" stroke="${accent}" stroke-width="0.9" stroke-opacity="0.45"/>
       <text x="100" y="164" text-anchor="middle" fill="${accent}" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="600">${safeBadge}</text>`
    : '';
  const textY = !compact && safeBadge ? 112 : 120;
  const fontSize = !compact && safeBadge ? 66 : 74;

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
      <defs>
        <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="${bg1}"/>
          <stop offset="100%" stop-color="${bg2}"/>
        </linearGradient>
      </defs>
      <rect width="200" height="200" fill="url(#${gradId})"/>
      ${ornamentSvg}
      <text x="100" y="${textY}" text-anchor="middle" fill="${textCol}" font-family="Georgia, 'Times New Roman', serif" font-size="${fontSize}" font-weight="bold" letter-spacing="2">${initials}</text>
      ${labelPillSvg}
    </svg>
  `.trim();
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

window.handleAvatarError = function (img, name, username = '') {
  if (!img || img.dataset.fallbackApplied === '1') return;
  img.dataset.fallbackApplied = '1';
  img.src = buildCreativeAvatarDataUri(name, username);
};

/**
 * Gerador Automático de Links de Afiliado Amazon (Monetização Global da Plataforma)
 * - Utiliza exclusivamente a Tag global PLATFORM_AMAZON_TAG
 */
function buildAmazonUrl(book) {
  const query = [book?.title, book?.author].filter(Boolean).join(' ').trim() || book?.isbn || book?.asin || 'livros';
  return `https://www.amazon.com.br/s?k=${encodeURIComponent(query)}&tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonKindleBookUrl(book) {
  const query = [book?.title, book?.author].filter(Boolean).join(' ').trim() || book?.isbn || book?.asin || 'ebook kindle';
  return `https://www.amazon.com.br/s?k=${encodeURIComponent(`${query} eBook Kindle`)}&i=digital-text&tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonAudibleBookUrl(book) {
  const query = [book?.title, book?.author].filter(Boolean).join(' ').trim() || book?.isbn || book?.asin || 'audiobook';
  return `https://www.amazon.com.br/s?k=${encodeURIComponent(`${query} audiobook Audible`)}&tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonKindleUnlimitedUrl() {
  return `https://www.amazon.com.br/kindle-dbs/hz/subscribe/ku?tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonAudibleHomeUrl() {
  return `https://www.amazon.com.br/hz/audible/mlp?tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonKindleDevicesUrl() {
  return `https://www.amazon.com.br/s?k=Kindle+Paperwhite+e-reader+capas&tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonBlackFridayMainUrl() {
  return `https://www.amazon.com.br/blackfriday?tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonBlackFridayBooksUrl() {
  return `https://www.amazon.com.br/s?k=ofertas+livros+box+black+friday&i=stripbooks&tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

function buildAmazonBlackFridayKindleUrl() {
  return `https://www.amazon.com.br/s?k=Kindle+Paperwhite+e-reader+oferta&tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
}

const READING_SETUPS = {
  kindle_paperwhite: {
    emoji: '📱',
    label: 'Meu Setup: Kindle Paperwhite',
    shortLabel: '📱 Kindle Paperwhite',
    query: 'Kindle Paperwhite Amazon'
  },
  kindle_11: {
    emoji: '📱',
    label: 'Meu Setup: Kindle 11ª Geração',
    shortLabel: '📱 Kindle 11ª Geração',
    query: 'Kindle 11 geracao Amazon'
  },
  physical_and_kindle: {
    emoji: '📖',
    label: 'Leio em Livro Físico & Kindle',
    shortLabel: '📖 Físico & Kindle',
    query: 'Kindle e-reader capas leitura'
  },
  kindle_unlimited: {
    emoji: '♾️',
    label: 'Leio no Kindle Unlimited',
    shortLabel: '♾️ Kindle Unlimited',
    urlType: 'ku'
  },
  audible: {
    emoji: '🎧',
    label: 'Ouço Audiobooks (Audible)',
    shortLabel: '🎧 Audiobooks',
    urlType: 'audible'
  },
  physical: {
    emoji: '📚',
    label: 'Fã de Livros Físicos',
    shortLabel: '📚 Livros Físicos',
    query: 'livros mais vendidos marcadores de pagina'
  }
};

function sanitizeReadingSetupKey(rawKey) {
  const key = String(rawKey || '').trim();
  return Object.prototype.hasOwnProperty.call(READING_SETUPS, key) ? key : '';
}

function getReadingSetupMeta(setupKey) {
  const cleanKey = sanitizeReadingSetupKey(setupKey);
  if (!cleanKey) return null;
  const spec = READING_SETUPS[cleanKey];
  let href = '';
  if (spec.urlType === 'ku') {
    href = buildAmazonKindleUnlimitedUrl();
  } else if (spec.urlType === 'audible') {
    href = buildAmazonAudibleHomeUrl();
  } else {
    href = `https://www.amazon.com.br/s?k=${encodeURIComponent(spec.query || 'Kindle Amazon')}&tag=${encodeURIComponent(PLATFORM_AMAZON_TAG)}`;
  }
  return {
    key: cleanKey,
    emoji: spec.emoji,
    label: spec.label,
    shortLabel: spec.shortLabel,
    href
  };
}

function normalizeUsername(raw) {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '');
}

function normalizeHandle(raw) {
  return normalizeUsername(raw);
}

function isHandleBlockedOnShelf(rawHandle, profile = appState?.profile) {
  const clean = normalizeHandle(rawHandle);
  if (!clean) return false;
  if (PLATFORM_BANNED_HANDLES.map(normalizeHandle).includes(clean)) return true;
  const blocked = Array.isArray(profile?.blockedUsers) ? profile.blockedUsers : [];
  return blocked.map(normalizeHandle).includes(clean);
}

function sanitizeLifeCatalogItem(item) {
  if (!item) return null;
  let rawTitle = '';
  let rawAuthor = '';
  let rawGenre = '';
  let rawSubgenre = '';
  let rawYear = '';
  let rawCover = '';
  if (Array.isArray(item)) {
    [rawTitle = '', rawAuthor = '', rawGenre = '', rawSubgenre = '', rawYear = '', rawCover = ''] = item;
  } else if (typeof item === 'object') {
    rawTitle = item.title ?? item.t ?? '';
    rawAuthor = item.author ?? item.a ?? '';
    rawGenre = item.genre ?? item.g ?? '';
    rawSubgenre = item.subgenre ?? item.s ?? '';
    rawYear = item.year ?? item.y ?? '';
    rawCover = item.coverUrl ?? item.c ?? '';
  }
  const title = String(rawTitle || '').trim();
  const author = String(rawAuthor || '').trim() || 'Autor desconhecido';
  const genre = String(rawGenre || '').trim() || 'Geral';
  const subgenre = String(rawSubgenre || '').trim();
  const year = String(rawYear || '').trim();
  const safeCover = safeExternalHttpUrl(rawCover).replace(/^http:\/\//i, 'https://');
  if (!title) return null;
  return { title, author, genre, subgenre, year, coverUrl: safeCover };
}

function sanitizeLifeCatalog(list) {
  const arr = Array.isArray(list) ? list : [];
  const seen = new Set();
  const clean = [];
  for (const raw of arr) {
    const item = sanitizeLifeCatalogItem(raw);
    if (!item) continue;
    const key = `${normalizeSearchText(item.title)}|${normalizeSearchText(item.author)}`;
    if (!item.title || seen.has(key)) continue;
    seen.add(key);
    clean.push(item);
    if (clean.length >= 2000) break;
  }
  return clean;
}

const PRESET_READING_CLUBS = {
  sabadosdomingos: {
    enabled: true,
    name: 'Clube de Leitura Sábados & Domingos',
    tagline: 'Um livro por mês sem pressa, troca sincera no grupo e encontro ao vivo no fim de semana.',
    badge: 'Turma Fundadora',
    nextMeeting: 'Encontro mensal ao vivo • 1 livro por mês',
    freeTier: {
      title: 'Aberto (Vitrine)',
      priceLabel: 'Grátis',
      perks: [
        'Acesso livre à estante oficial do clube',
        'Livro do mês em destaque e histórico de já lidos',
        'Links seguros para comprar ou ler no Kindle'
      ],
      ctaLabel: 'Acompanhar Grátis',
      ctaUrl: ''
    },
    paidTier: {
      title: 'Membro do Clube',
      priceLabel: 'R$ 19,90/mês',
      perks: [
        'Votação mensal do próximo livro do clube',
        'Grupo fechado no WhatsApp com metas semanais',
        '1 encontro ao vivo por mês no fim de semana',
        'Roteiro simples de perguntas para o debate'
      ],
      ctaLabel: 'Quero ser Membro',
      ctaUrl: ''
    }
  }
};

function createDefaultReadingClub(overrides = {}) {
  return {
    enabled: Boolean(overrides.enabled ?? false),
    customized: Boolean(overrides.customized ?? false),
    name: String(overrides.name || 'Clube de Leitura').trim().slice(0, 80) || 'Clube de Leitura',
    tagline: String(overrides.tagline || 'Lemos 1 livro por mês juntos e nos encontramos ao vivo para conversar sobre a história.').trim().slice(0, 220),
    badge: String(overrides.badge ?? 'Turma Fundadora').trim().slice(0, 36),
    nextMeeting: String(overrides.nextMeeting || '').trim().slice(0, 120),
    freeTier: {
      title: String(overrides.freeTier?.title || 'Aberto (Vitrine)').trim().slice(0, 50) || 'Aberto (Vitrine)',
      priceLabel: String(overrides.freeTier?.priceLabel || 'Grátis').trim().slice(0, 30) || 'Grátis',
      perks: Array.isArray(overrides.freeTier?.perks) && overrides.freeTier.perks.length > 0
        ? overrides.freeTier.perks.slice(0, 6)
        : [
            'Acesso à estante oficial do clube',
            'Livro do mês e histórico de leituras anteriores',
            'Links seguros para comprar o livro ou ler no Kindle'
          ],
      ctaLabel: String(overrides.freeTier?.ctaLabel || 'Acompanhar Grátis').trim().slice(0, 40) || 'Acompanhar Grátis',
      ctaUrl: safeClubCheckoutUrl(overrides.freeTier?.ctaUrl || '')
    },
    paidTier: {
      title: String(overrides.paidTier?.title || 'Membro do Clube').trim().slice(0, 50) || 'Membro do Clube',
      priceLabel: String(overrides.paidTier?.priceLabel || 'R$ 19,90/mês').trim().slice(0, 30) || 'R$ 19,90/mês',
      perks: Array.isArray(overrides.paidTier?.perks) && overrides.paidTier.perks.length > 0
        ? overrides.paidTier.perks.slice(0, 6)
        : [
            'Votação mensal do próximo livro do clube',
            'Grupo fechado no WhatsApp com metas semanais',
            '1 encontro ao vivo por mês (Google Meet/Zoom)',
            'Roteiro simples de perguntas para o debate'
          ],
      ctaLabel: String(overrides.paidTier?.ctaLabel || 'Quero ser Membro').trim().slice(0, 40) || 'Quero ser Membro',
      ctaUrl: safeClubCheckoutUrl(overrides.paidTier?.ctaUrl || '')
    }
  };
}

function sanitizeReadingClub(raw, username = '') {
  const cleanUser = normalizeUsername(username);
  if (!raw || typeof raw !== 'object') {
    const preset = cleanUser ? PRESET_READING_CLUBS[cleanUser] : null;
    return preset ? createDefaultReadingClub({ ...preset, customized: false }) : null;
  }

  const sanitizeTierPerks = (rawPerks, defaults) => {
    const arr = Array.isArray(rawPerks)
      ? rawPerks
      : String(rawPerks || '').split(/\r?\n/);
    const clean = arr
      .map((line) => String(line || '').trim().slice(0, 120))
      .filter((line) => line && !findProhibitedContentReason(line))
      .slice(0, 6);
    return clean.length > 0 ? clean : defaults;
  };

  const defaults = createDefaultReadingClub();
  const baseFree = raw.freeTier && typeof raw.freeTier === 'object' ? raw.freeTier : {};
  const basePaid = raw.paidTier && typeof raw.paidTier === 'object' ? raw.paidTier : {};

  return {
    enabled: Boolean(raw.enabled),
    customized: Boolean(raw.customized),
    name: String(raw.name || defaults.name).trim().slice(0, 80) || defaults.name,
    tagline: String(raw.tagline ?? defaults.tagline).trim().slice(0, 220),
    badge: String(raw.badge ?? '').trim().slice(0, 36),
    nextMeeting: String(raw.nextMeeting ?? '').trim().slice(0, 120),
    freeTier: {
      title: String(baseFree.title || defaults.freeTier.title).trim().slice(0, 50) || defaults.freeTier.title,
      priceLabel: String(baseFree.priceLabel || defaults.freeTier.priceLabel).trim().slice(0, 30) || defaults.freeTier.priceLabel,
      perks: sanitizeTierPerks(baseFree.perks, defaults.freeTier.perks),
      ctaLabel: String(baseFree.ctaLabel || defaults.freeTier.ctaLabel).trim().slice(0, 40) || defaults.freeTier.ctaLabel,
      ctaUrl: safeClubCheckoutUrl(baseFree.ctaUrl || '')
    },
    paidTier: {
      title: String(basePaid.title || defaults.paidTier.title).trim().slice(0, 50) || defaults.paidTier.title,
      priceLabel: String(basePaid.priceLabel || defaults.paidTier.priceLabel).trim().slice(0, 30) || defaults.paidTier.priceLabel,
      perks: sanitizeTierPerks(basePaid.perks, defaults.paidTier.perks),
      ctaLabel: String(basePaid.ctaLabel || defaults.paidTier.ctaLabel).trim().slice(0, 40) || defaults.paidTier.ctaLabel,
      ctaUrl: safeClubCheckoutUrl(basePaid.ctaUrl || '')
    }
  };
}

function sanitizeProfile(profile = {}, fallback = {}) {
  const username = normalizeUsername(profile.username || fallback.username || 'oseunome') || 'oseunome';
  const rawFollowing = Array.isArray(profile.following)
    ? profile.following
    : (Array.isArray(fallback.following) ? fallback.following : []);
  const following = [...new Set(
    rawFollowing
      .map((u) => normalizeUsername(u))
      .filter((u) => u && u !== username)
  )];
  const rawBlocked = Array.isArray(profile.blockedUsers)
    ? profile.blockedUsers
    : (Array.isArray(fallback.blockedUsers) ? fallback.blockedUsers : []);
  const blockedUsers = [...new Set(
    rawBlocked
      .map((u) => normalizeHandle(u))
      .filter((u) => u && u !== username)
  )];
  const commentsDisabled = Boolean(profile.commentsDisabled ?? fallback.commentsDisabled ?? false);
  const readingSetup = sanitizeReadingSetupKey(profile.readingSetup ?? fallback.readingSetup ?? '');
  const rawLifeCatalog = Array.isArray(profile.lifeCatalog)
    ? profile.lifeCatalog
    : (Array.isArray(fallback.lifeCatalog) ? fallback.lifeCatalog : []);
  const lifeCatalog = sanitizeLifeCatalog(rawLifeCatalog);
  const lifeCatalogCustomized = Boolean(profile.lifeCatalogCustomized ?? fallback.lifeCatalogCustomized ?? false);
  const readingClub = sanitizeReadingClub(profile.readingClub ?? fallback.readingClub ?? null, username);

  return {
    name: String(profile.name ?? fallback.name ?? 'Leitor(a)').trim() || 'Leitor(a)',
    username,
    bio: String(profile.bio ?? fallback.bio ?? ''),
    avatarUrl: String(profile.avatarUrl ?? fallback.avatarUrl ?? ''),
    instagramUrl: safeInstagramUrl(profile.instagramUrl ?? fallback.instagramUrl ?? ''),
    readingSetup,
    following,
    blockedUsers,
    commentsDisabled,
    lifeCatalog,
    lifeCatalogCustomized,
    readingClub
  };
}

function sanitizeBook(book = {}) {
  const rawCover = String(book.coverUrl || '').trim();
  const isbnKey = cleanIsbn(book.isbn);
  let resolvedCover = rawCover;
  if (
    isbnKey &&
    SEED_ISBN_COVERS[isbnKey] &&
    (!rawCover || /covers\.openlibrary\.org\/b\/isbn\//i.test(rawCover))
  ) {
    resolvedCover = SEED_ISBN_COVERS[isbnKey];
  }

  return {
    id: book.id || generateId('book'),
    title: String(book.title || '').trim() || 'Sem título',
    author: String(book.author || '').trim() || 'Autor desconhecido',
    coverUrl: resolvedCover,
    shelf: ['reading', 'read', 'wishlist'].includes(book.shelf) ? book.shelf : 'wishlist',
    rating: Math.max(0, Math.min(5, Number(book.rating) || 0)),
    progress: Math.max(0, Math.min(100, Number(book.progress) || 0)),
    superIndico: Boolean(book.superIndico),
    bookTag: String(book.bookTag || '').trim().slice(0, 48),
    synopsis: String(book.synopsis || ''),
    review: String(book.review || ''),
    isbn: String(book.isbn || ''),
    createdAt: book.createdAt || new Date().toISOString()
  };
}

function applySuperIndicoFlagToBooks(books = [], superIndicoIds = [], bookTags = {}) {
  const idSet = new Set(Array.isArray(superIndicoIds) ? superIndicoIds.map(String) : []);
  const tagMap = bookTags && typeof bookTags === 'object' ? bookTags : {};
  return (Array.isArray(books) ? books : []).map((b) => {
    const clean = sanitizeBook(b);
    const sid = String(clean.id || '');
    if (idSet.has(sid)) {
      clean.superIndico = true;
    }
    if (tagMap[sid]) {
      clean.bookTag = String(tagMap[sid]).trim().slice(0, 48);
    }
    return clean;
  });
}

function renderBookTagBadge(book, compact = false) {
  const tag = String(book?.bookTag || '').trim();
  if (!tag) return '';
  const sizeCls = compact ? 'text-[11px] px-2.5 py-0.5' : 'text-xs px-2.5 py-1';
  return `<span class="inline-flex items-center gap-1 ${sizeCls} rounded-full font-semibold bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-200 border border-stone-200/80 dark:border-stone-700">🏷️ ${escapeHtml(tag)}</span>`;
}

function renderStars(rating, sizeClass = 'w-4 h-4') {
  const num = Math.max(0, Math.min(5, Number(rating) || 0));
  if (num === 0) return '';
  let html = '<div class="inline-flex items-center gap-0.5" aria-label="Nota ' + num + ' de 5 estrelas">';
  for (let i = 1; i <= 5; i++) {
    const filled = i <= num;
    html += `<svg class="${sizeClass} ${filled ? 'text-amber-500 fill-amber-400' : 'text-stone-300 dark:text-stone-700'}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="${filled ? 'currentColor' : 'none'}"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
  }
  html += '</div>';
  return html;
}

function formatRelativeDate(isoStr) {
  if (!isoStr) return '';
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getShelfMeta(shelf) {
  switch (shelf) {
    case 'reading':
      return {
        label: '📖 Lendo Agora',
        badgeClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
      };
    case 'read':
      return {
        label: '⭐ Já Lidos & Recomendados',
        badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300'
      };
    case 'wishlist':
    default:
      return {
        label: '🎯 Quero Ler',
        badgeClass: 'bg-sky-100 text-sky-800 dark:bg-sky-950/70 dark:text-sky-300'
      };
  }
}

/* ==========================================================================
   PERSISTÊNCIA LOCAL + MULTI-USUÁRIO + SUPABASE AUTH & REST
   ========================================================================== */
function loadAuthSession() {
  try {
    const raw = localStorage.getItem(AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function setAuthSession(session) {
  authSession = session || null;
  try {
    if (authSession) {
      localStorage.setItem(AUTH_KEY, JSON.stringify(authSession));
    } else {
      localStorage.removeItem(AUTH_KEY);
    }
  } catch (err) {
    console.warn('Erro ao salvar sessão:', err);
  }
}

function findLocalAccountById(userId) {
  return (appState?.accounts || []).find((a) => a.userId === userId) || null;
}

function findLocalAccountByUsername(username) {
  const target = normalizeUsername(username);
  if (!target) return null;
  return (appState?.accounts || []).find((a) => normalizeUsername(a.profile?.username) === target) || null;
}

function findLocalAccountByIdentifier(identifier) {
  const raw = String(identifier || '').trim().toLowerCase();
  if (!raw) return null;
  const slug = normalizeUsername(raw);
  return (appState?.accounts || []).find((a) => (
    String(a.email || '').trim().toLowerCase() === raw ||
    (slug && normalizeUsername(a.profile?.username) === slug)
  )) || null;
}

function loadAccountIntoWorkingState(account) {
  if (!account) return;
  const unpacked = unpackClubsAndAccountMeta(account.clubs || []);
  const profile = sanitizeProfile(account.profile, {
    following: unpacked.following,
    readingSetup: unpacked.readingSetup,
    blockedUsers: unpacked.blockedUsers,
    commentsDisabled: unpacked.commentsDisabled,
    lifeCatalog: unpacked.lifeCatalog,
    lifeCatalogCustomized: unpacked.lifeCatalogCustomized,
    readingClub: unpacked.readingClub
  });
  if (unpacked.following.length > 0 && profile.following.length === 0) {
    profile.following = unpacked.following;
  }
  if (!profile.readingSetup && unpacked.readingSetup) {
    profile.readingSetup = unpacked.readingSetup;
  }
  if (PRESET_LIFE_CATALOG_FILES[profile.username]) {
    const cached = presetLifeCatalogCache[profile.username];
    if (Array.isArray(cached) && cached.length > 0) {
      if (profile.lifeCatalog.length === 0 && !profile.lifeCatalogCustomized) {
        profile.lifeCatalog = cached.map((item) => ({ ...item }));
        if (account.profile) account.profile.lifeCatalog = profile.lifeCatalog.map((item) => ({ ...item }));
      } else if (profile.lifeCatalog.length > 0 && profile.lifeCatalog.some((b) => !b.coverUrl)) {
        const { merged, updatedCount } = mergePresetLifeCovers(profile.lifeCatalog, cached);
        if (updatedCount > 0) {
          profile.lifeCatalog = merged;
          if (account.profile) account.profile.lifeCatalog = merged.map((item) => ({ ...item }));
        }
      }
    }
  }
  appState.profile = { ...profile };
  appState.clubs = unpacked.clubs.map((c) => ({ ...c }));
  appState.books = applySuperIndicoFlagToBooks(account.books || [], unpacked.superIndicoIds, unpacked.bookTags);
  appState.activePublicUsername = profile.username;
  void ensurePresetLifeCatalogForAccount(account);
}

function commitWorkingStateToOwnerAccount() {
  if (!authSession || !appState) return;
  if (!Array.isArray(appState.accounts)) appState.accounts = [];

  let account = findLocalAccountById(authSession.userId);
  const existingFollowing = account?.profile?.following || [];
  const mergedProfileInput = {
    ...appState.profile,
    readingSetup: appState.profile?.readingSetup ?? account?.profile?.readingSetup ?? '',
    blockedUsers: Array.isArray(appState.profile?.blockedUsers)
      ? appState.profile.blockedUsers
      : (account?.profile?.blockedUsers || []),
    commentsDisabled: typeof appState.profile?.commentsDisabled === 'boolean'
      ? appState.profile.commentsDisabled
      : Boolean(account?.profile?.commentsDisabled),
    lifeCatalog: Array.isArray(appState.profile?.lifeCatalog)
      ? appState.profile.lifeCatalog
      : (account?.profile?.lifeCatalog || []),
    lifeCatalogCustomized: typeof appState.profile?.lifeCatalogCustomized === 'boolean'
      ? appState.profile.lifeCatalogCustomized
      : Boolean(account?.profile?.lifeCatalogCustomized),
    readingClub: appState.profile?.readingClub ?? account?.profile?.readingClub ?? null,
    following: Array.isArray(appState.profile?.following) && appState.profile.following.length > 0
      ? appState.profile.following
      : existingFollowing
  };
  const cleanProfile = sanitizeProfile(mergedProfileInput, { username: authSession.username });
  appState.profile = cleanProfile;
  appState.activePublicUsername = cleanProfile.username;

  if (!account) {
    account = {
      userId: authSession.userId,
      email: authSession.email || '',
      password: '',
      passwordHash: '',
      profile: { ...cleanProfile },
      clubs: [],
      books: []
    };
    appState.accounts.unshift(account);
  }

  account.profile = { ...cleanProfile };
  account.clubs = (appState.clubs || []).filter((c) => c && !c._meta).map((c) => ({ ...c }));
  account.books = (appState.books || []).map((b) => sanitizeBook(b));
  saveState();
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const seed = createSeedState();

      let accounts = [];
      if (Array.isArray(parsed.accounts) && parsed.accounts.length > 0) {
        accounts = parsed.accounts.map((acc) => {
          const unpacked = unpackClubsAndAccountMeta(acc.clubs || []);
          const prof = sanitizeProfile(acc.profile, {
            following: unpacked.following,
            readingSetup: unpacked.readingSetup,
            blockedUsers: unpacked.blockedUsers,
            commentsDisabled: unpacked.commentsDisabled,
            lifeCatalog: unpacked.lifeCatalog,
            lifeCatalogCustomized: unpacked.lifeCatalogCustomized,
            readingClub: unpacked.readingClub
          });
          return {
            userId: acc.userId || generateId('usr'),
            email: acc.email || '',
            password: acc.passwordHash ? '' : (acc.password || ''),
            passwordHash: acc.passwordHash || unpacked.passwordHash || '',
            profile: prof,
            clubs: unpacked.clubs,
            books: applySuperIndicoFlagToBooks(acc.books || [], unpacked.superIndicoIds, unpacked.bookTags)
          };
        });
      } else {
        // Migração automática do estado MVP v1 para estrutura multi-usuário
        const migratedProfile = sanitizeProfile(parsed.profile, seed.profile);
        accounts = [{
          userId: DEMO_USER_ID,
          email: 'demo@naminhaestante.app',
          password: '',
          passwordHash: DEMO_PASSWORD_HASH,
          profile: migratedProfile,
          clubs: Array.isArray(parsed.clubs) ? parsed.clubs : seed.clubs,
          books: Array.isArray(parsed.books) ? parsed.books.map(sanitizeBook) : seed.books
        }];
      }

      // Garante que os perfis padrão da comunidade nunca sumam do diretório público
      accounts = mergeEditorialVitrinesIntoAccounts(mergeDefaultCommunityAccounts(accounts));

      const activeUsername = normalizeUsername(parsed.activePublicUsername || parsed.profile?.username) || accounts[0].profile.username;
      const activeAcc = accounts.find((a) => normalizeUsername(a.profile.username) === activeUsername) || accounts[0];

      // Em produção, trava as credenciais globais do projeto para evitar desconexão acidental pelo localStorage
      const savedSb = parsed.supabase || {};
      const supabaseConfig = {
        url: String(DEFAULT_SUPABASE_URL || savedSb.url || '').trim(),
        anonKey: String(DEFAULT_SUPABASE_ANON_KEY || savedSb.anonKey || '').trim()
      };

      return {
        accounts,
        activePublicUsername: activeAcc.profile.username,
        profile: { ...activeAcc.profile },
        clubs: activeAcc.clubs.map((c) => ({ ...c })),
        books: activeAcc.books.map((b) => sanitizeBook(b)),
        comments: Array.isArray(parsed.comments) ? parsed.comments : seed.comments,
        supabase: supabaseConfig
      };
    }
  } catch (err) {
    console.warn('Erro ao ler localStorage, carregando dados iniciais:', err);
  }
  const initial = createSeedState();
  saveState(initial);
  return initial;
}

function saveState(stateToSave = appState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stateToSave));
  } catch (err) {
    console.warn('Não foi possível salvar no localStorage:', err);
  }
}

function getSupabaseCreds() {
  const url = String(appState?.supabase?.url || DEFAULT_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const anonKey = String(appState?.supabase?.anonKey || DEFAULT_SUPABASE_ANON_KEY || '').trim();
  return { url, anonKey };
}

function isSupabaseConfigured() {
  const { url, anonKey } = getSupabaseCreds();
  return Boolean(url && anonKey);
}

async function supabaseAuthRequest(endpoint, body = null, { method = 'POST', token = null } = {}) {
  const baseUrl = String(appState.supabase.url || '').trim().replace(/\/+$/, '');
  const anonKey = String(appState.supabase.anonKey || '').trim();
  if (!baseUrl || !anonKey) {
    throw new Error('Supabase não configurado.');
  }

  const headers = {
    apikey: anonKey,
    'Content-Type': 'application/json'
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${baseUrl}/auth/v1/${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });

  const text = await response.text();
  const parsed = text ? JSON.parse(text) : null;
  if (!response.ok) {
    const msg = parsed?.msg || parsed?.error_description || parsed?.error || response.statusText;
    throw new Error(msg);
  }
  return parsed;
}

async function refreshSupabaseTokenIfNeeded() {
  if (!authSession || authSession.mode !== 'supabase' || !authSession.refreshToken) {
    return false;
  }
  try {
    const data = await supabaseAuthRequest('token?grant_type=refresh_token', {
      refresh_token: authSession.refreshToken
    });
    if (data?.access_token) {
      setAuthSession({
        ...authSession,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || authSession.refreshToken
      });
      return true;
    }
  } catch (_) {
    // Refresh falhou
  }
  return false;
}

async function supabaseFetch(path, options = {}, retryOn401 = true) {
  const baseUrl = String(appState.supabase.url || '').trim().replace(/\/+$/, '');
  const anonKey = String(appState.supabase.anonKey || '').trim();
  if (!baseUrl || !anonKey) {
    throw new Error('Supabase não configurado.');
  }

  const explicitToken = options.explicitToken || '';
  const useUserToken = !explicitToken && options.useUserToken !== false && authSession?.mode === 'supabase' && authSession?.accessToken;
  const bearerToken = explicitToken || (useUserToken ? authSession.accessToken : (anonKey.startsWith('eyJ') ? anonKey : ''));

  const headers = {
    apikey: anonKey,
    'Content-Type': 'application/json',
    ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
    ...(options.headers || {})
  };

  const fetchOpts = { ...options };
  delete fetchOpts.useUserToken;
  delete fetchOpts.explicitToken;

  const response = await fetch(`${baseUrl}/rest/v1/${path}`, {
    ...fetchOpts,
    headers
  });

  if (response.status === 401 && useUserToken && retryOn401) {
    const refreshed = await refreshSupabaseTokenIfNeeded();
    if (refreshed) {
      return supabaseFetch(path, options, false);
    }
    if (authSession?.mode === 'supabase') {
      setAuthSession({ ...authSession, accessToken: null });
    }
    return supabaseFetch(path, { ...options, useUserToken: false }, false);
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Supabase (${response.status}): ${errText || response.statusText}`);
  }

  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

const PUBLIC_PROFILE_FIELDS = 'id,username,name,bio,avatar_url,instagram_url,clubs,updated_at';

function isDemoAccount(accOrUserId) {
  const uid = typeof accOrUserId === 'string'
    ? accOrUserId
    : (accOrUserId?.userId || accOrUserId?.id || '');
  return String(uid || '').startsWith('demo_');
}

const EDITORIAL_VITRINE_SLUGS = new Set([
  'vitrine_atual',
  'vitrine_kafka',
  'vitrine_docente',
  'vitrine_academica',
  'vitrine_classicos'
]);

function isEditorialVitrine(accOrIdentifier) {
  if (!accOrIdentifier) return false;
  if (typeof accOrIdentifier === 'string') {
    const clean = normalizeUsername(accOrIdentifier);
    return String(accOrIdentifier).startsWith('vitrine_') || clean.startsWith('vitrine_') || EDITORIAL_VITRINE_SLUGS.has(clean);
  }
  const uid = String(accOrIdentifier.userId || accOrIdentifier.id || '');
  const slug = normalizeUsername(accOrIdentifier.profile?.username || accOrIdentifier.username || '');
  return uid.startsWith('vitrine_') || slug.startsWith('vitrine_') || EDITORIAL_VITRINE_SLUGS.has(slug);
}

function isAccountPubliclyVisibleInDirectory(acc) {
  if (!acc || isDemoAccount(acc)) return false;
  if (isEditorialVitrine(acc)) return true;
  const booksCount = Array.isArray(acc.books) ? acc.books.length : 0;
  const lifeCount = Array.isArray(acc.profile?.lifeCatalog) ? acc.profile.lifeCatalog.length : 0;
  return booksCount > 0 || lifeCount > 0;
}

let editorialVitrinesCache = null;
let editorialVitrinesPromise = null;

function sanitizeEditorialVitrineAccount(rawAcc) {
  if (!rawAcc || !rawAcc.profile?.username) return null;
  const unpacked = unpackClubsAndAccountMeta(rawAcc.clubs || []);
  const profile = sanitizeProfile(rawAcc.profile, {
    following: unpacked.following,
    readingSetup: unpacked.readingSetup,
    blockedUsers: unpacked.blockedUsers,
    commentsDisabled: unpacked.commentsDisabled,
    lifeCatalog: unpacked.lifeCatalog,
    lifeCatalogCustomized: unpacked.lifeCatalogCustomized,
    readingClub: unpacked.readingClub
  });
  const slug = normalizeUsername(profile.username);
  return {
    userId: String(rawAcc.userId || `vitrine_${slug}`),
    email: '',
    password: '',
    passwordHash: '',
    profile,
    clubs: unpacked.clubs || [],
    books: applySuperIndicoFlagToBooks(rawAcc.books || [], unpacked.superIndicoIds, unpacked.bookTags)
  };
}

function mergeEditorialVitrinesIntoAccounts(accounts = []) {
  const list = Array.isArray(accounts) ? [...accounts] : [];
  if (!Array.isArray(editorialVitrinesCache) || editorialVitrinesCache.length === 0) return list;

  const existingBySlug = new Map();
  list.forEach((acc, idx) => {
    const slug = normalizeUsername(acc?.profile?.username);
    if (slug) existingBySlug.set(slug, idx);
  });

  const toAppend = [];
  for (const vitrine of editorialVitrinesCache) {
    const cleanVitrine = sanitizeEditorialVitrineAccount(vitrine);
    if (!cleanVitrine) continue;
    const slug = normalizeUsername(cleanVitrine.profile.username);
    if (existingBySlug.has(slug)) {
      const idx = existingBySlug.get(slug);
      const current = list[idx];
      // Preserva vitrine oficial se a entrada local estiver vazia ou for vitrine
      if (isEditorialVitrine(current) && (!Array.isArray(current.books) || current.books.length === 0)) {
        list[idx] = cleanVitrine;
      }
    } else {
      toAppend.push(cleanVitrine);
    }
  }
  return [...list, ...toAppend];
}

function isHomeDirectoryFirstRoute() {
  return !getRequestedUsernameFromUrl();
}

function syncPublicDirectoryPlacement() {
  const viewPublic = document.getElementById('view-public');
  const dirEl = document.getElementById('public-profiles-section');
  const shelfEl = document.getElementById('active-shelf-wrapper');
  if (!viewPublic || !dirEl || !shelfEl) return;

  const homeFirst = isHomeDirectoryFirstRoute();
  dirEl.classList.remove('order-2', 'order-3');
  shelfEl.classList.remove('order-2', 'order-3');
  dirEl.classList.add(homeFirst ? 'order-2' : 'order-3');
  shelfEl.classList.add(homeFirst ? 'order-3' : 'order-2');

  const children = [...viewPublic.children];
  const dirIdx = children.indexOf(dirEl);
  const shelfIdx = children.indexOf(shelfEl);
  if (homeFirst && dirIdx > shelfIdx) {
    viewPublic.insertBefore(dirEl, shelfEl);
  } else if (!homeFirst && shelfIdx > dirIdx) {
    viewPublic.insertBefore(shelfEl, dirEl);
  }
}

function sortCommunityAccounts(accounts = []) {
  return [...(Array.isArray(accounts) ? accounts : [])].sort((a, b) => {
    const booksA = Array.isArray(a?.books) ? a.books.length : 0;
    const booksB = Array.isArray(b?.books) ? b.books.length : 0;
    const lifeA = Array.isArray(a?.profile?.lifeCatalog) ? a.profile.lifeCatalog.length : 0;
    const lifeB = Array.isArray(b?.profile?.lifeCatalog) ? b.profile.lifeCatalog.length : 0;
    const totalDiff = (booksB + lifeB) - (booksA + lifeA);
    if (totalDiff !== 0) return totalDiff;
    const booksDiff = booksB - booksA;
    if (booksDiff !== 0) return booksDiff;
    const nameA = String(a?.profile?.name || a?.profile?.username || '');
    const nameB = String(b?.profile?.name || b?.profile?.username || '');
    return nameA.localeCompare(nameB, 'pt-BR');
  });
}

async function ensureEditorialVitrinesLoaded() {
  if (Array.isArray(editorialVitrinesCache)) {
    if (appState?.accounts) {
      appState.accounts = mergeEditorialVitrinesIntoAccounts(appState.accounts);
    }
    return editorialVitrinesCache;
  }
  if (!editorialVitrinesPromise) {
    editorialVitrinesPromise = (async () => {
      try {
        const res = await fetch('data/vitrines-editoriais.json?v=20261202vitrines');
        if (!res.ok) return [];
        const parsed = await res.json();
        const rawList = Array.isArray(parsed)
          ? parsed
          : (Array.isArray(parsed?.vitrines) ? parsed.vitrines : []);
        const cleanList = rawList.map(sanitizeEditorialVitrineAccount).filter(Boolean);
        editorialVitrinesCache = cleanList;
        return cleanList;
      } catch (err) {
        console.warn('Falha ao carregar vitrines editoriais:', err);
        return [];
      } finally {
        editorialVitrinesPromise = null;
      }
    })();
  }
  const loaded = await editorialVitrinesPromise;
  if (loaded.length > 0 && appState?.accounts) {
    appState.accounts = mergeEditorialVitrinesIntoAccounts(appState.accounts);
  }
  return loaded;
}

async function fetchPublicProfiles(queryString = 'order=updated_at.asc') {
  const qs = queryString ? `${queryString}&` : '';
  try {
    return await supabaseFetch(`public_profiles?${qs}select=${PUBLIC_PROFILE_FIELDS}`, { useUserToken: false });
  } catch (_) {
    return await supabaseFetch(`profile_settings?${qs}select=${PUBLIC_PROFILE_FIELDS}`, { useUserToken: false });
  }
}

function packClubsWithAccountMeta(clubs = [], profile = {}, passwordHash = '', books = []) {
  const cleanClubs = (Array.isArray(clubs) ? clubs : []).filter((c) => c && !c._meta);
  const following = Array.isArray(profile?.following)
    ? [...new Set(profile.following.map(normalizeUsername).filter(Boolean))]
    : [];
  const blockedUsers = Array.isArray(profile?.blockedUsers)
    ? [...new Set(profile.blockedUsers.map(normalizeHandle).filter(Boolean))]
    : [];
  const commentsDisabled = Boolean(profile?.commentsDisabled);
  const readingSetup = sanitizeReadingSetupKey(profile?.readingSetup);
  const lifeCatalog = sanitizeLifeCatalog(profile?.lifeCatalog);
  const lifeCatalogCustomized = Boolean(profile?.lifeCatalogCustomized);
  const readingClub = sanitizeReadingClub(profile?.readingClub, profile?.username);
  const superIndicoIds = [...new Set(
    (Array.isArray(books) ? books : [])
      .filter((b) => b && b.superIndico && b.id)
      .map((b) => String(b.id))
  )];
  const bookTags = {};
  for (const b of (Array.isArray(books) ? books : [])) {
    const tag = String(b?.bookTag || '').trim().slice(0, 48);
    if (b?.id && tag) {
      bookTags[String(b.id)] = tag;
    }
  }
  const meta = {
    _meta: 'nme_account_meta',
    following,
    ...(readingSetup ? { readingSetup } : {}),
    ...(blockedUsers.length > 0 ? { blockedUsers } : {}),
    ...(commentsDisabled ? { commentsDisabled: true } : {}),
    ...(superIndicoIds.length > 0 ? { superIndicoIds } : {}),
    ...(Object.keys(bookTags).length > 0 ? { bookTags } : {}),
    ...(lifeCatalog.length > 0 ? {
      lifeCatalog: lifeCatalog.map((b) => (b.coverUrl
        ? [b.title, b.author, b.genre, b.subgenre, b.year, b.coverUrl]
        : [b.title, b.author, b.genre, b.subgenre, b.year]))
    } : {}),
    ...(lifeCatalogCustomized ? { lifeCatalogCustomized: true } : {}),
    ...(readingClub && (readingClub.enabled || readingClub.customized) ? { readingClub } : {})
  };
  return [...cleanClubs, meta];
}

function unpackClubsAndAccountMeta(rawClubs = []) {
  const list = Array.isArray(rawClubs) ? rawClubs : [];
  const clubs = [];
  let following = [];
  let readingSetup = '';
  let blockedUsers = [];
  let commentsDisabled = false;
  let superIndicoIds = [];
  let bookTags = {};
  let lifeCatalog = [];
  let lifeCatalogCustomized = false;
  let readingClub = null;
  let passwordHash = '';

  for (const item of list) {
    if (item && item._meta === 'nme_account_meta') {
      if (Array.isArray(item.following)) {
        following = [...new Set(item.following.map((u) => normalizeUsername(u)).filter(Boolean))];
      }
      if (item.readingSetup) {
        readingSetup = sanitizeReadingSetupKey(item.readingSetup);
      }
      if (Array.isArray(item.blockedUsers)) {
        blockedUsers = [...new Set(item.blockedUsers.map((u) => normalizeHandle(u)).filter(Boolean))];
      }
      if (typeof item.commentsDisabled === 'boolean') {
        commentsDisabled = item.commentsDisabled;
      }
      if (Array.isArray(item.superIndicoIds)) {
        superIndicoIds = [...new Set(item.superIndicoIds.map(String).filter(Boolean))];
      }
      if (item.bookTags && typeof item.bookTags === 'object' && !Array.isArray(item.bookTags)) {
        for (const [k, v] of Object.entries(item.bookTags)) {
          const cleanTag = String(v || '').trim().slice(0, 48);
          if (k && cleanTag) bookTags[String(k)] = cleanTag;
        }
      }
      if (Array.isArray(item.lifeCatalog)) {
        lifeCatalog = sanitizeLifeCatalog(item.lifeCatalog);
      }
      if (typeof item.lifeCatalogCustomized === 'boolean') {
        lifeCatalogCustomized = item.lifeCatalogCustomized;
      }
      if (item.readingClub && typeof item.readingClub === 'object') {
        readingClub = sanitizeReadingClub(item.readingClub);
      }
      if (item.passwordHash) {
        passwordHash = String(item.passwordHash);
      }
    } else if (item && item.name) {
      clubs.push(item);
    }
  }

  return { clubs, following, readingSetup, blockedUsers, commentsDisabled, superIndicoIds, bookTags, lifeCatalog, lifeCatalogCustomized, readingClub, passwordHash };
}

function mergePresetLifeCovers(existingList = [], presetItems = []) {
  const coverMap = new Map();
  for (const b of (Array.isArray(presetItems) ? presetItems : [])) {
    if (!b || !b.coverUrl) continue;
    const key = `${normalizeSearchText(b.title)}|${normalizeSearchText(b.author)}`;
    if (!coverMap.has(key)) coverMap.set(key, b.coverUrl);
  }
  let updatedCount = 0;
  const merged = (Array.isArray(existingList) ? existingList : []).map((item) => {
    if (!item || item.coverUrl) return item;
    const key = `${normalizeSearchText(item.title)}|${normalizeSearchText(item.author)}`;
    const matchedCover = coverMap.get(key);
    if (!matchedCover) return item;
    updatedCount += 1;
    return { ...item, coverUrl: matchedCover };
  });
  return { merged, updatedCount };
}

async function ensurePresetLifeCatalogForAccount(account) {
  const slug = normalizeUsername(account?.profile?.username);
  const filePath = PRESET_LIFE_CATALOG_FILES[slug];
  if (!slug || !filePath) return;

  const existing = Array.isArray(account?.profile?.lifeCatalog) ? account.profile.lifeCatalog : [];
  const needsInitialLoad = !account?.profile?.lifeCatalogCustomized && existing.length === 0;
  const needsCoverBackfill = existing.length > 0 && !presetLifeCoversHydrated[slug] && existing.some((b) => !b.coverUrl);
  if (!needsInitialLoad && !needsCoverBackfill) return;

  const applyItems = (items) => {
    presetLifeCoversHydrated[slug] = true;
    if (!Array.isArray(items) || items.length === 0) return;

    let didChange = false;
    if (account.profile) {
      if (!account.profile.lifeCatalogCustomized && (!account.profile.lifeCatalog || account.profile.lifeCatalog.length === 0)) {
        account.profile.lifeCatalog = items.map((b) => ({ ...b }));
        didChange = true;
      } else if (Array.isArray(account.profile.lifeCatalog) && account.profile.lifeCatalog.some((b) => !b.coverUrl)) {
        const { merged, updatedCount } = mergePresetLifeCovers(account.profile.lifeCatalog, items);
        if (updatedCount > 0) {
          account.profile.lifeCatalog = merged;
          didChange = true;
        }
      }
    }

    if (normalizeUsername(appState?.profile?.username) === slug) {
      if (!appState.profile.lifeCatalogCustomized && (!Array.isArray(appState.profile.lifeCatalog) || appState.profile.lifeCatalog.length === 0)) {
        appState.profile.lifeCatalog = items.map((b) => ({ ...b }));
        didChange = true;
      } else if (Array.isArray(appState.profile.lifeCatalog) && appState.profile.lifeCatalog.some((b) => !b.coverUrl)) {
        const { merged, updatedCount } = mergePresetLifeCovers(appState.profile.lifeCatalog, items);
        if (updatedCount > 0) {
          appState.profile.lifeCatalog = merged;
          didChange = true;
        }
      }
    }

    if (didChange) {
      if (typeof saveState === 'function') saveState();
      if (normalizeUsername(appState?.profile?.username) === slug) {
        if (document.getElementById('reading-books-container')) {
          renderPublicShelf();
        }
        if (document.getElementById('admin-life-list')) {
          renderAdminLifeCatalog();
        }
        refreshIcons();
      }
    }
  };

  if (Array.isArray(presetLifeCatalogCache[slug]) && presetLifeCatalogCache[slug].length > 0) {
    applyItems(presetLifeCatalogCache[slug]);
    return;
  }

  if (presetLifeCatalogPending[slug]) {
    const items = await presetLifeCatalogPending[slug];
    applyItems(items);
    return;
  }

  presetLifeCatalogPending[slug] = (async () => {
    try {
      const fetchUrl = (window.location.protocol === 'http:' || window.location.protocol === 'https:')
        ? (isPrettyRoutesEnvironment() ? `/${filePath}` : filePath)
        : '';
      if (!fetchUrl) return [];
      const separator = fetchUrl.includes('?') ? '&' : '?';
      const res = await fetch(`${fetchUrl}${separator}v=${PRESET_LIFE_CATALOG_VERSION}`, { cache: 'no-cache' });
      if (!res.ok) return [];
      const parsed = await res.json();
      const sanitized = sanitizeLifeCatalog(parsed);
      presetLifeCatalogCache[slug] = sanitized;
      return sanitized;
    } catch (_) {
      return [];
    } finally {
      delete presetLifeCatalogPending[slug];
    }
  })();

  const items = await presetLifeCatalogPending[slug];
  applyItems(items);
}

function getOrCreatePresetShowcaseAccount(username) {
  const slug = normalizeUsername(username);
  const existing = findLocalAccountByUsername(slug);
  if (existing) return existing;
  if (!PRESET_LIFE_CATALOG_FILES[slug]) return null;

  const displayName = slug === 'mona_vasco' ? 'Mona Vasco' : `@${slug}`;
  const presetAcc = {
    userId: `preset_${slug}`,
    email: '',
    password: '',
    passwordHash: '',
    profile: sanitizeProfile({
      name: displayName,
      username: slug,
      bio: 'Acervo literário com os livros marcantes da vida inteira organizados por gênero.'
    }),
    clubs: [],
    books: []
  };
  if (Array.isArray(appState?.accounts)) {
    appState.accounts.push(presetAcc);
  }
  return presetAcc;
}

function toDbProfile(profile, clubs, userId, email = '', passwordHash = '', books = null) {
  const ownerAcc = findLocalAccountById(userId);
  const resolvedHash = passwordHash || ownerAcc?.passwordHash || '';
  const resolvedBooks = Array.isArray(books)
    ? books
    : (ownerAcc?.books || (normalizeUsername(appState?.profile?.username) === normalizeUsername(profile?.username) ? (appState?.books || []) : []));
  return {
    id: userId,
    email: String(email || '').trim().toLowerCase(),
    username: normalizeUsername(profile.username),
    name: profile.name,
    bio: profile.bio || '',
    avatar_url: profile.avatarUrl || '',
    instagram_url: profile.instagramUrl || '',
    clubs: packClubsWithAccountMeta(clubs, profile, resolvedHash, resolvedBooks),
    updated_at: new Date().toISOString()
  };
}

function toDbBook(book, userId) {
  return {
    id: book.id,
    user_id: userId,
    title: book.title,
    author: book.author,
    cover_url: book.coverUrl || '',
    shelf: book.shelf,
    rating: Number(book.rating) || 0,
    progress: Number(book.progress) || 0,
    synopsis: book.synopsis || '',
    review: book.review || '',
    isbn: book.isbn || '',
    created_at: book.createdAt || new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

function fromDbBook(row) {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    coverUrl: row.cover_url || '',
    shelf: row.shelf || 'wishlist',
    rating: Number(row.rating) || 0,
    progress: Number(row.progress) || 0,
    synopsis: row.synopsis || '',
    review: row.review || '',
    isbn: row.isbn || '',
    createdAt: row.created_at || new Date().toISOString()
  };
}

function toDbComment(comment) {
  return {
    id: comment.id,
    book_id: comment.bookId,
    author_name: comment.authorName,
    author_handle: comment.authorHandle || '',
    text: comment.text,
    rating: Number(comment.rating) || 0,
    created_at: comment.createdAt || new Date().toISOString()
  };
}

function fromDbComment(row) {
  return {
    id: row.id,
    bookId: row.book_id,
    authorName: row.author_name,
    authorHandle: row.author_handle || '',
    text: row.text,
    rating: Number(row.rating) || 0,
    createdAt: row.created_at || new Date().toISOString()
  };
}

function canWriteToSupabaseOwnerData() {
  return isSupabaseConfigured() && Boolean(authSession?.userId);
}

async function syncSpecificProfileInBackground(account) {
  if (!isSupabaseConfigured() || !account || !account.userId || !account.profile) return;
  try {
    const isCurrentOwner = Boolean(authSession?.userId && authSession.userId === account.userId);
    await supabaseFetch('profile_settings', {
      method: 'POST',
      useUserToken: isCurrentOwner,
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(
        toDbProfile(account.profile, account.clubs || [], account.userId, account.email || '', account.passwordHash || '', account.books || [])
      )
    });
  } catch (err) {
    console.warn('Falha ao sincronizar perfil no Supabase:', err);
  }
}

async function syncProfileInBackground() {
  if (!canWriteToSupabaseOwnerData()) return;
  const ownAcc = findLocalAccountById(authSession.userId);
  if (ownAcc) {
    await syncSpecificProfileInBackground(ownAcc);
    return;
  }
  try {
    await supabaseFetch('profile_settings', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(toDbProfile(appState.profile, appState.clubs, authSession.userId, authSession.email || '', '', appState.books || []))
    });
  } catch (err) {
    console.warn('Falha ao sincronizar perfil no Supabase:', err);
  }
}

async function syncBookInBackground(book, ownerUserId = authSession?.userId) {
  if (!isSupabaseConfigured() || !ownerUserId) return;
  try {
    await supabaseFetch('books', {
      method: 'POST',
      useUserToken: ownerUserId === authSession?.userId,
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(toDbBook(book, ownerUserId))
    });
  } catch (err) {
    // Se o perfil ainda não existir em profile_settings, cria o perfil e reenvia o livro
    if (String(err?.message || '').includes('23503') || String(err?.message || '').toLowerCase().includes('foreign key')) {
      try {
        const ownerAcc = findLocalAccountById(ownerUserId);
        if (ownerAcc) {
          await syncSpecificProfileInBackground(ownerAcc);
        } else {
          await syncProfileInBackground();
        }
        await supabaseFetch('books', {
          method: 'POST',
          useUserToken: ownerUserId === authSession?.userId,
          headers: { Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify(toDbBook(book, ownerUserId))
        });
        return;
      } catch (retryErr) {
        console.warn('Falha ao sincronizar livro após criar perfil:', retryErr);
      }
    }
    console.warn('Falha ao sincronizar livro no Supabase:', err);
  }
}

async function deleteBookInBackground(bookId) {
  if (!canWriteToSupabaseOwnerData()) return;
  try {
    await supabaseFetch(`books?id=eq.${encodeURIComponent(bookId)}&user_id=eq.${encodeURIComponent(authSession.userId)}`, {
      method: 'DELETE'
    });
  } catch (err) {
    console.warn('Falha ao excluir livro no Supabase:', err);
  }
}

async function syncCommentInBackground(comment) {
  if (!isSupabaseConfigured()) return;
  try {
    await supabaseFetch('comments', {
      method: 'POST',
      useUserToken: true,
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(toDbComment(comment))
    });
  } catch (err) {
    console.warn('Falha ao salvar comentário no Supabase:', err);
  }
}

async function deleteCommentInBackground(commentId) {
  if (!isSupabaseConfigured() || !commentId) return;
  try {
    await supabaseFetch(`comments?id=eq.${encodeURIComponent(commentId)}`, {
      method: 'DELETE'
    });
  } catch (err) {
    console.warn('Falha ao excluir comentário no Supabase:', err);
  }
}

async function syncAccountsToSupabase(accountsList = [], commentsList = []) {
  if (!isSupabaseConfigured()) return;

  const profileRows = [];
  const bookRows = [];
  const seenProfileIds = new Set();
  const seenUsernames = new Set();

  for (const acc of accountsList) {
    if (!acc || !acc.userId || !acc.profile) continue;
    const slug = normalizeUsername(acc.profile.username);
    if (!slug || seenProfileIds.has(acc.userId) || seenUsernames.has(slug)) continue;
    seenProfileIds.add(acc.userId);
    seenUsernames.add(slug);

    profileRows.push(toDbProfile(acc.profile, acc.clubs || [], acc.userId, acc.email || '', acc.passwordHash || '', acc.books || []));
    for (const book of (acc.books || [])) {
      bookRows.push(toDbBook(sanitizeBook(book), acc.userId));
    }
  }

  if (profileRows.length > 0) {
    await supabaseFetch('profile_settings', {
      method: 'POST',
      useUserToken: false,
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(profileRows)
    });
  }

  if (bookRows.length > 0) {
    await supabaseFetch('books', {
      method: 'POST',
      useUserToken: false,
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(bookRows)
    });
  }

  const validBookIds = new Set(bookRows.map((b) => b.id));
  const commentsToSync = (commentsList || []).filter((c) => c && c.id && c.bookId && (validBookIds.size === 0 || validBookIds.has(c.bookId)));
  if (commentsToSync.length > 0) {
    await supabaseFetch('comments', {
      method: 'POST',
      useUserToken: false,
      headers: { Prefer: 'resolution=merge-duplicates' },
      body: JSON.stringify(commentsToSync.map(toDbComment))
    });
  }
}

window.handleSaveSupabaseConfig = async function (event) {
  event.preventDefault();
  const url = document.getElementById('sb-url').value.trim().replace(/\/+$/, '');
  const anonKey = document.getElementById('sb-key').value.trim();

  appState.supabase = { url, anonKey };
  saveState();
  updateSupabaseBadges();

  if (!url || !anonKey) {
    if (authSession?.mode === 'supabase') {
      setAuthSession(null);
      updateAuthHeaderUI();
    }
    showToast('Credenciais limpas. Operando em modo local.', 'ℹ️');
    return;
  }

  try {
    await fetchPublicProfiles('limit=1');
    showToast('Conexão com Supabase verificada! Clique em "Enviar Estante Local" para publicar seus perfis.', '✅');
  } catch (err) {
    showToast(`Configuração salva, mas o teste falhou: ${err.message}`, '⚠️');
  }
};

window.syncAllToSupabase = async function () {
  if (!isSupabaseConfigured()) {
    showToast('Serviço de sincronização indisponível no momento.', '⚠️');
    return;
  }

  if (!authSession?.userId) {
    openAuthModal('login');
    showToast('Entre na sua conta para sincronizar sua estante com segurança.', '🔐');
    return;
  }

  try {
    if (normalizeUsername(appState.profile?.username) === normalizeUsername(authSession.username)) {
      commitWorkingStateToOwnerAccount();
    }

    const ownAccount = findLocalAccountById(authSession.userId);
    if (!ownAccount) {
      showToast('Conta autenticada não encontrada localmente para sincronizar.', '⚠️');
      return;
    }

    const ownBookIds = new Set((ownAccount.books || []).map((b) => b.id));
    const ownComments = (appState.comments || []).filter((c) => ownBookIds.has(c.bookId));

    await syncAccountsToSupabase([ownAccount], ownComments);
    showToast(`Sua estante @${ownAccount.profile.username} foi sincronizada com segurança!`, '☁️');
  } catch (err) {
    showToast(`Erro ao enviar para o Supabase: ${err.message}`, '❌');
  }
};

window.pullFromSupabase = async function ({ silent = false, targetUsername = null } = {}) {
  if (!isSupabaseConfigured()) {
    if (!silent) showToast('Configure o Supabase antes de baixar os dados.', '⚠️');
    return;
  }

  try {
    const desiredUser = normalizeUsername(
      targetUsername || getRequestedUsernameFromUrl() || authSession?.username || appState.activePublicUsername
    );

    const [profiles, allBooks, allComments] = await Promise.all([
      fetchPublicProfiles('order=updated_at.asc'),
      supabaseFetch('books?select=*&order=created_at.desc', { useUserToken: false }),
      supabaseFetch('comments?select=*&order=created_at.desc', { useUserToken: false })
    ]);

    const booksRows = Array.isArray(allBooks) ? allBooks : [];
    const commentsRows = Array.isArray(allComments) ? allComments : [];

    if (Array.isArray(profiles) && profiles.length > 0) {
      const dbAccounts = profiles.map((p) => {
        const unpacked = unpackClubsAndAccountMeta(p.clubs);
        const existingLocal = findLocalAccountById(p.id);
        const rawUserBooks = booksRows.filter((b) => b.user_id === p.id).map(fromDbBook);
        const userBooks = applySuperIndicoFlagToBooks(rawUserBooks, unpacked.superIndicoIds, unpacked.bookTags);
        return {
          userId: p.id,
          email: existingLocal?.email || '',
          password: '',
          passwordHash: existingLocal?.passwordHash || '',
          profile: sanitizeProfile({
            name: p.name,
            username: p.username,
            bio: p.bio,
            avatarUrl: p.avatar_url,
            instagramUrl: p.instagram_url,
            readingSetup: unpacked.readingSetup,
            following: unpacked.following,
            blockedUsers: unpacked.blockedUsers,
            commentsDisabled: unpacked.commentsDisabled,
            lifeCatalog: unpacked.lifeCatalog,
            lifeCatalogCustomized: unpacked.lifeCatalogCustomized,
            readingClub: unpacked.readingClub
          }),
          clubs: unpacked.clubs,
          books: userBooks
        };
      });

      const dbIds = new Set(dbAccounts.map((a) => a.userId));
      const dbUsernames = new Set(dbAccounts.map((a) => normalizeUsername(a.profile.username)));

      // Sincroniza automaticamente apenas se for a própria conta logada criada localmente e ainda ausente no banco
      const localOnlyOwnAccounts = (appState.accounts || []).filter((acc) => {
        const isDemo = String(acc.userId || '').startsWith('demo_');
        const slug = normalizeUsername(acc.profile?.username);
        const belongsToSession = Boolean(authSession?.userId && acc.userId === authSession.userId);
        return !isDemo && belongsToSession && acc.userId && !dbIds.has(acc.userId) && slug && !dbUsernames.has(slug);
      });

      if (localOnlyOwnAccounts.length > 0) {
        void syncAccountsToSupabase(localOnlyOwnAccounts, appState.comments || []).catch((err) => {
          console.warn('Falha ao enviar sua conta local para o Supabase:', err);
        });
      }

      // Mantém as vitrines editoriais e os perfis padrão da comunidade disponíveis sem sobrescrever contas reais
      const mergedAccounts = mergeEditorialVitrinesIntoAccounts(
        mergeDefaultCommunityAccounts([...dbAccounts, ...localOnlyOwnAccounts])
      );

      appState.accounts = mergedAccounts;

      const selectedAcc =
        (desiredUser && mergedAccounts.find((a) => normalizeUsername(a.profile.username) === desiredUser)) ||
        (desiredUser && getOrCreatePresetShowcaseAccount(desiredUser)) ||
        mergedAccounts.find((a) => normalizeUsername(a.profile?.username) === 'vitrine_atual') ||
        mergedAccounts.find((a) => isAccountPubliclyVisibleInDirectory(a)) ||
        mergedAccounts.find((a) => !isDemoAccount(a)) ||
        mergedAccounts[0];

      loadAccountIntoWorkingState(selectedAcc);

      const loadedComments = commentsRows.map(fromDbComment);
      const loadedCommentIds = new Set(loadedComments.map((c) => c.id));
      const localOnlyComments = (appState.comments || []).filter((c) => !loadedCommentIds.has(c.id));
      appState.comments = [...loadedComments, ...localOnlyComments];

      saveState();
      renderAll();
      void healAllShelfCoversInBackground();
      if (!silent) showToast(`Estante @${selectedAcc.profile.username} carregada do Supabase!`, '☁️');
    } else if (Array.isArray(profiles) && profiles.length === 0) {
      if (Array.isArray(appState.accounts) && appState.accounts.length > 0) {
        await syncAccountsToSupabase(appState.accounts, appState.comments || []);
        if (!silent) showToast('Comunidade inicial enviada para o Supabase!', '☁️');
      } else if (!silent) {
        showToast('Nenhum perfil encontrado no Supabase ainda.', 'ℹ️');
      }
    }
  } catch (err) {
    if (!silent) showToast(`Erro ao baixar do Supabase: ${err.message}`, '❌');
  }
};

window.copySupabaseSchema = async function () {
  try {
    await navigator.clipboard.writeText(SUPABASE_SCHEMA_SQL);
    showToast('SQL das tabelas copiado para a área de transferência!', '📋');
  } catch (_) {
    showToast('Copie o SQL diretamente do arquivo supabase_schema.sql.', 'ℹ️');
  }
};

/* ==========================================================================
   AUTENTICAÇÃO MULTI-USUÁRIO (CRIAR CONTA, ENTRAR, SAIR, TROCAR CONTA)
   ========================================================================== */
function updateDashboardAuthGateUI() {
  const gate = document.getElementById('dashboard-auth-gate');
  const adminEl = document.getElementById('view-admin');
  if (!gate || !adminEl) return;
  const loggedIn = Boolean(authSession && authSession.userId);
  gate.classList.toggle('hidden', loggedIn);
  adminEl.classList.toggle('hidden', !loggedIn);
}

function updateAuthHeaderUI() {
  const btnAuth = document.getElementById('btn-header-auth');
  const userActions = document.getElementById('header-user-actions');
  const badgeText = document.getElementById('header-user-badge-text');
  const adminAccountLabel = document.getElementById('admin-current-account-label');

  if (authSession && authSession.userId) {
    if (btnAuth) btnAuth.classList.add('hidden');
    if (userActions) {
      userActions.classList.remove('hidden');
      userActions.classList.add('flex');
    }
    if (badgeText) badgeText.textContent = `@${authSession.username || 'conta'}`;
    if (adminAccountLabel) {
      adminAccountLabel.textContent = `@${authSession.username || 'conta'}`;
    }
  } else {
    if (btnAuth) btnAuth.classList.remove('hidden');
    if (userActions) {
      userActions.classList.add('hidden');
      userActions.classList.remove('flex');
    }
    if (adminAccountLabel) adminAccountLabel.textContent = '';
  }

  updateDashboardAuthGateUI();
}

function renderLocalAccountSwitcher() {
  const section = document.getElementById('auth-local-accounts-section');
  const list = document.getElementById('auth-local-accounts-list');
  if (section) section.classList.add('hidden');
  if (list) list.innerHTML = '';
}

window.openAuthModal = function (tab = 'login') {
  const modal = document.getElementById('auth-modal');
  if (!modal) {
    const gate = document.getElementById('dashboard-auth-gate');
    if (gate) {
      switchAuthTab(tab);
      gate.scrollIntoView({ behavior: 'smooth', block: 'start' });
      refreshIcons();
    }
    return;
  }
  switchAuthTab(tab);
  renderLocalAccountSwitcher();
  updateSignupUsernamePreview(document.getElementById('signup-username')?.value || '');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  document.body.classList.add('overflow-hidden');
  refreshIcons();
};

window.closeAuthModal = function () {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  document.body.classList.remove('overflow-hidden');
};

window.switchAuthTab = function (tab) {
  const isSignup = tab === 'signup';
  const loginForm = document.getElementById('auth-login-form');
  const signupForm = document.getElementById('auth-signup-form');
  if (loginForm) loginForm.classList.toggle('hidden', isSignup);
  if (signupForm) signupForm.classList.toggle('hidden', !isSignup);

  document.querySelectorAll('.auth-tab').forEach((btn) => {
    const active = btn.dataset.authTab === (isSignup ? 'signup' : 'login');
    btn.className = active
      ? 'auth-tab px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition bg-white dark:bg-stone-900 text-stone-900 dark:text-white shadow-sm'
      : 'auth-tab px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white';
  });
};

window.updateSignupUsernamePreview = function (raw) {
  const slug = normalizeUsername(raw) || 'seunome';
  const el = document.getElementById('signup-url-preview');
  if (el) el.textContent = isPrettyRoutesEnvironment() ? `/${slug}` : `?u=${slug}`;
};

function buildGoogleOAuthAuthorizeUrl() {
  const { url } = getSupabaseCreds();
  const baseUrl = String(url || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  let redirectTarget = 'https://naminhaestante.com.br/dashboard';
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    redirectTarget = isPrettyRoutesEnvironment()
      ? `${window.location.origin}/dashboard`
      : `${window.location.origin}${window.location.pathname}`;
  }
  return `${baseUrl}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectTarget)}`;
}

window.handleGoogleOAuthLogin = async function () {
  if (!isSupabaseConfigured()) {
    showToast('Login com Google indisponível offline no momento.', '⚠️');
    return;
  }
  const btn = document.getElementById('btn-google-oauth');
  if (btn) btn.disabled = true;

  try {
    const { url, anonKey } = getSupabaseCreds();
    const baseUrl = String(url || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
    const key = String(anonKey || DEFAULT_SUPABASE_ANON_KEY).trim();

    try {
      const res = await fetch(`${baseUrl}/auth/v1/settings`, {
        method: 'GET',
        headers: key ? { apikey: key } : {}
      });
      if (res.ok) {
        const settings = await res.json().catch(() => null);
        if (settings && settings.external && settings.external.google === false) {
          switchAuthTab('signup');
          document.getElementById('signup-name')?.focus();
          showToast('Login com Google ainda não ativado no servidor. Crie sua estante com e-mail e senha abaixo!', 'ℹ️');
          return;
        }
      }
    } catch (_) {
      // Se não for possível checar /auth/v1/settings, prossegue com o fluxo padrão
    }

    const oauthUrl = buildGoogleOAuthAuthorizeUrl();
    window.location.assign(oauthUrl);
  } finally {
    if (btn) btn.disabled = false;
  }
};

async function resolveAvailableUsername(desiredRaw) {
  const base = normalizeUsername(desiredRaw) || `leitor${Date.now().toString().slice(-4)}`;
  let candidate = base.length >= 2 ? base : `leitor${base}`;
  if (!isSupabaseConfigured()) return candidate;

  for (let i = 0; i < 6; i++) {
    const slug = i === 0 ? candidate : `${candidate}${Math.floor(10 + Math.random() * 89)}`;
    const existing = await fetchPublicProfiles(`username=eq.${encodeURIComponent(slug)}&limit=1`).catch(() => []);
    if (!Array.isArray(existing) || existing.length === 0) {
      return slug;
    }
  }
  return `${candidate}${Date.now().toString().slice(-4)}`;
}

async function handleOAuthCallbackFromUrl() {
  const rawHash = String(window.location.hash || '');
  const rawSearch = String(window.location.search || '');
  const hashClean = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  const searchClean = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch;

  const hashParams = new URLSearchParams(hashClean);
  const queryParams = new URLSearchParams(searchClean);

  const errorDesc = hashParams.get('error_description') || queryParams.get('error_description') || '';
  if (errorDesc) {
    showToast(`Falha no login Google: ${errorDesc}`, '❌');
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {}
    return false;
  }

  const accessToken = hashParams.get('access_token') || '';
  const refreshToken = hashParams.get('refresh_token') || null;
  if (!accessToken || !isSupabaseConfigured()) return false;

  try {
    const { url, anonKey } = getSupabaseCreds();
    const userRes = await fetch(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${accessToken}`
      }
    });
    const userData = await userRes.json().catch(() => null);
    if (!userRes.ok || !userData?.id) {
      throw new Error(userData?.message || 'Não foi possível validar sua conta Google.');
    }

    const userId = userData.id;
    const email = String(userData.email || '').trim().toLowerCase();
    const meta = userData.user_metadata || {};

    const byId = await supabaseFetch(
      `profile_settings?id=eq.${encodeURIComponent(userId)}&select=*`,
      { useUserToken: true, explicitToken: accessToken }
    ).catch(() => []);
    let profileRow = Array.isArray(byId) && byId[0] ? byId[0] : null;

    if (!profileRow && email) {
      const byEmail = await supabaseFetch(
        `profile_settings?email=eq.${encodeURIComponent(email)}&select=*`,
        { useUserToken: false }
      ).catch(() => []);
      if (Array.isArray(byEmail) && byEmail[0]) {
        profileRow = byEmail[0];
      }
    }

    const rowMeta = profileRow ? unpackClubsAndAccountMeta(profileRow.clubs) : null;
    let profileObj;
    let clubsArr = [];

    if (profileRow) {
      profileObj = sanitizeProfile({
        name: profileRow.name,
        username: profileRow.username,
        bio: profileRow.bio,
        avatarUrl: profileRow.avatar_url || meta.avatar_url || meta.picture || '',
        instagramUrl: profileRow.instagram_url,
        readingSetup: rowMeta?.readingSetup || '',
        following: rowMeta?.following || [],
        blockedUsers: rowMeta?.blockedUsers || [],
        commentsDisabled: Boolean(rowMeta?.commentsDisabled),
        lifeCatalog: rowMeta?.lifeCatalog || [],
        lifeCatalogCustomized: Boolean(rowMeta?.lifeCatalogCustomized),
        readingClub: rowMeta?.readingClub || null
      });
      clubsArr = rowMeta?.clubs || [];
    } else {
      const googleName = String(meta.full_name || meta.name || email.split('@')[0] || 'Leitor(a)').trim();
      const chosenUsername = await resolveAvailableUsername(meta.preferred_username || email.split('@')[0] || googleName);
      profileObj = sanitizeProfile({
        name: googleName,
        username: chosenUsername,
        bio: '',
        avatarUrl: safeUrl(meta.avatar_url || meta.picture || '', ''),
        instagramUrl: '',
        following: getVisitorFollowing().filter((u) => u && u !== chosenUsername)
      });
      await supabaseFetch('profile_settings', {
        method: 'POST',
        useUserToken: true,
        explicitToken: accessToken,
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify(toDbProfile(profileObj, [], userId, email, '', []))
      });
    }

    const remoteBooks = await supabaseFetch(
      `books?user_id=eq.${encodeURIComponent(userId)}&select=*&order=created_at.desc`,
      { useUserToken: false }
    ).catch(() => []);
    const loadedBooks = applySuperIndicoFlagToBooks(
      (Array.isArray(remoteBooks) ? remoteBooks : []).map(fromDbBook).map(sanitizeBook),
      rowMeta?.superIndicoIds,
      rowMeta?.bookTags
    );

    const ownerAccount = {
      userId,
      email,
      password: '',
      passwordHash: rowMeta?.passwordHash || '',
      profile: profileObj,
      clubs: clubsArr,
      books: loadedBooks
    };

    const ownerIdx = (appState.accounts || []).findIndex(
      (a) => a.userId === userId || normalizeUsername(a.profile?.username) === profileObj.username
    );
    if (ownerIdx !== -1) {
      appState.accounts[ownerIdx] = ownerAccount;
    } else {
      appState.accounts.unshift(ownerAccount);
    }

    setAuthSession({
      userId,
      email,
      username: profileObj.username,
      accessToken,
      refreshToken,
      mode: 'supabase'
    });

    loadAccountIntoWorkingState(ownerAccount);
    saveState();
    await applyPendingBookCopyAfterAuth();

    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {}

    updateAuthHeaderUI();
    renderAll();
    showToast(`Conectado com Google como @${profileObj.username}!`, '🎉');
    return true;
  } catch (err) {
    showToast(`Erro ao finalizar login com Google: ${err.message}`, '❌');
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch (_) {}
    return false;
  }
}

window.switchLocalAccount = async function (userId) {
  const acc = findLocalAccountById(userId);
  if (!acc) return;

  setAuthSession({
    userId: acc.userId,
    email: acc.email,
    username: acc.profile.username,
    accessToken: null,
    refreshToken: null,
    mode: 'local'
  });
  loadAccountIntoWorkingState(acc);
  saveState();
  await applyPendingBookCopyAfterAuth();
  closeAuthModal();
  updateAuthHeaderUI();
  renderAll();
  if (pendingAdminAfterAuth || currentMainView === 'admin') {
    if (!isDashboardPage()) {
      pendingAdminAfterAuth = false;
      window.location.href = getDashboardUrl();
      return;
    }
    pendingAdminAfterAuth = false;
    switchMainView('admin');
  }
  showToast(`Conectado como @${acc.profile.username}!`, '✅');
};

window.loginWithDemoAccount = function () {
  if (isSupabaseConfigured()) {
    showToast('No modo Supabase, entre com seu e-mail ou crie uma conta na aba ao lado.', 'ℹ️');
    switchAuthTab('signup');
    return;
  }
  let demoAcc = findLocalAccountById(DEMO_USER_ID) || findLocalAccountByUsername('leitoracriativa');
  if (!demoAcc) {
    demoAcc = createDemoAccount();
    appState.accounts.unshift(demoAcc);
    saveState();
  }
  switchLocalAccount(demoAcc.userId);
};

window.handleAuthLogin = async function (event) {
  event.preventDefault();
  const identifier = document.getElementById('login-identifier').value.trim();
  const password = document.getElementById('login-password').value;
  if (!identifier || !password) return;

  const submitBtn = document.getElementById('btn-auth-login-submit');
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (isSupabaseConfigured()) {
      const isEmailLogin = identifier.includes('@');
      const localAcc = findLocalAccountByIdentifier(identifier);

      // Consulta apenas campos públicos sanitizados (sem e-mail nem hash) quando buscando por @username
      let remoteProfiles = [];
      if (!isEmailLogin) {
        try {
          const res = await fetchPublicProfiles(`username=eq.${encodeURIComponent(normalizeUsername(identifier))}&limit=1`);
          if (Array.isArray(res)) remoteProfiles = res;
        } catch (_) {}
      }

      const remoteProfile = remoteProfiles[0] || null;
      const remoteMeta = remoteProfile ? unpackClubsAndAccountMeta(remoteProfile.clubs) : null;
      const resolvedEmail = isEmailLogin
        ? identifier.toLowerCase()
        : (localAcc?.email || '');

      let userId = '';
      let accessToken = null;
      let refreshToken = null;
      let userMeta = {};

      if (resolvedEmail && resolvedEmail.includes('@')) {
        try {
          const authData = await supabaseAuthRequest('token?grant_type=password', {
            email: resolvedEmail,
            password
          });
          if (authData?.user && authData?.access_token) {
            userId = authData.user.id;
            accessToken = authData.access_token;
            refreshToken = authData.refresh_token || null;
            userMeta = authData.user.user_metadata || {};
          }
        } catch (authErr) {
          const passwordMatches = await verifyAccountPassword(password, localAcc, remoteMeta);
          if (passwordMatches && (remoteProfile || localAcc)) {
            userId = remoteProfile?.id || localAcc?.userId || '';
          } else {
            throw authErr;
          }
        }
      } else if (await verifyAccountPassword(password, localAcc, remoteMeta)) {
        userId = remoteProfile?.id || localAcc?.userId || '';
      } else if (!isEmailLogin) {
        showToast('Para sua privacidade, entre com seu e-mail cadastrado ou use "Continuar com o Google".', '🔐');
        return;
      }

      if (!userId) {
        showToast('E-mail/@username ou senha incorretos.', '❌');
        return;
      }

      let profileRow = remoteProfile;
      if (!profileRow) {
        const byId = await supabaseFetch(
          `profile_settings?id=eq.${encodeURIComponent(userId)}&select=*`,
          { useUserToken: Boolean(accessToken), explicitToken: accessToken || '' }
        ).catch(() => []);
        if (Array.isArray(byId) && byId[0]) {
          profileRow = byId[0];
        }
      }

      const rowMeta = profileRow ? unpackClubsAndAccountMeta(profileRow.clubs) : null;
      const computedHash = rowMeta?.passwordHash || localAcc?.passwordHash || (await hashPasswordSha256(password));

      let profileObj;
      let clubsArr = [];
      if (profileRow) {
        profileObj = sanitizeProfile({
          name: profileRow.name,
          username: profileRow.username,
          bio: profileRow.bio,
          avatarUrl: profileRow.avatar_url,
          instagramUrl: profileRow.instagram_url,
          readingSetup: rowMeta?.readingSetup || localAcc?.profile?.readingSetup || '',
          following: rowMeta?.following || localAcc?.profile?.following || [],
          blockedUsers: rowMeta?.blockedUsers || localAcc?.profile?.blockedUsers || [],
          commentsDisabled: Boolean(rowMeta?.commentsDisabled ?? localAcc?.profile?.commentsDisabled),
          lifeCatalog: rowMeta?.lifeCatalog || localAcc?.profile?.lifeCatalog || [],
          lifeCatalogCustomized: Boolean(rowMeta?.lifeCatalogCustomized ?? localAcc?.profile?.lifeCatalogCustomized),
          readingClub: rowMeta?.readingClub || localAcc?.profile?.readingClub || null
        });
        clubsArr = rowMeta?.clubs || [];
      } else if (localAcc) {
        profileObj = sanitizeProfile(localAcc.profile);
        clubsArr = Array.isArray(localAcc.clubs) ? localAcc.clubs.filter((c) => c && !c._meta) : [];
        await supabaseFetch('profile_settings', {
          method: 'POST',
          useUserToken: Boolean(accessToken),
          explicitToken: accessToken || '',
          headers: { Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify(toDbProfile(profileObj, clubsArr, userId, resolvedEmail, computedHash, localAcc?.books || []))
        });
      } else {
        const fallbackUsername = normalizeUsername(userMeta?.username || resolvedEmail.split('@')[0]) || `leitor${Date.now().toString().slice(-4)}`;
        profileObj = sanitizeProfile({
          name: userMeta?.name || fallbackUsername,
          username: fallbackUsername
        });
        await supabaseFetch('profile_settings', {
          method: 'POST',
          useUserToken: Boolean(accessToken),
          explicitToken: accessToken || '',
          headers: { Prefer: 'resolution=merge-duplicates' },
          body: JSON.stringify(toDbProfile(profileObj, [], userId, resolvedEmail, computedHash, []))
        });
      }

      const books = await supabaseFetch(
        `books?user_id=eq.${encodeURIComponent(userId)}&select=*&order=created_at.desc`,
        { useUserToken: false }
      ).catch(() => []);

      const rawLoadedBooks = Array.isArray(books) && books.length > 0
        ? books.map(fromDbBook).map(sanitizeBook)
        : (localAcc?.books || []).map(sanitizeBook);
      const loadedBooks = applySuperIndicoFlagToBooks(rawLoadedBooks, rowMeta?.superIndicoIds, rowMeta?.bookTags);

      const ownerAccount = {
        userId,
        email: resolvedEmail,
        password: '',
        passwordHash: computedHash,
        profile: profileObj,
        clubs: clubsArr,
        books: loadedBooks
      };

      const ownerIdx = (appState.accounts || []).findIndex(
        (a) => a.userId === userId || normalizeUsername(a.profile?.username) === profileObj.username
      );
      if (ownerIdx !== -1) {
        appState.accounts[ownerIdx] = ownerAccount;
      } else {
        appState.accounts.unshift(ownerAccount);
      }

      setAuthSession({
        userId,
        email: resolvedEmail,
        username: profileObj.username,
        accessToken,
        refreshToken,
        mode: 'supabase'
      });

      loadAccountIntoWorkingState(ownerAccount);
      commitWorkingStateToOwnerAccount();

      // Se a conta antiga ainda não tinha passwordHash no banco, grava agora com segurança
      if (profileRow && !rowMeta?.passwordHash && computedHash) {
        void syncSpecificProfileInBackground(ownerAccount);
      }

      await applyPendingBookCopyAfterAuth();

      document.getElementById('auth-login-form').reset();
      closeAuthModal();
      updateAuthHeaderUI();
      renderAll();
      if (isDashboardPage()) {
        pendingAdminAfterAuth = false;
        switchMainView('admin');
      } else if (pendingAdminAfterAuth) {
        pendingAdminAfterAuth = false;
        window.location.href = getDashboardUrl();
        return;
      }
      showToast(`Bem-vindo(a), @${profileObj.username}!`, '✅');
      return;
    }

    // Modo Local (localStorage)
    const acc = findLocalAccountByIdentifier(identifier);
    if (!acc || !(await verifyAccountPassword(password, acc, null))) {
      showToast('E-mail/@username ou senha incorretos.', '❌');
      return;
    }

    await switchLocalAccount(acc.userId);
    document.getElementById('auth-login-form').reset();
  } catch (err) {
    showToast(`Erro ao entrar: ${err.message}`, '❌');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
};

window.handleAuthSignup = async function (event) {
  event.preventDefault();
  const name = document.getElementById('signup-name').value.trim();
  const username = normalizeUsername(document.getElementById('signup-username').value);
  const email = document.getElementById('signup-email').value.trim().toLowerCase();
  const password = document.getElementById('signup-password').value;
  const bio = document.getElementById('signup-bio').value.trim();
  const instagramUrl = document.getElementById('signup-instagram').value.trim();
  const readingSetup = sanitizeReadingSetupKey(document.getElementById('signup-reading-setup')?.value || '');

  if (!name || !username || username.length < 2) {
    showToast('Escolha um @username válido com pelo menos 2 caracteres (letras/números).', '⚠️');
    return;
  }
  if (!email || password.length < 6) {
    showToast('Informe um e-mail válido e senha com no mínimo 6 caracteres.', '⚠️');
    return;
  }

  const signupSecurityErr =
    findProhibitedContentReason(name, { blockAnyUrl: true }) ||
    findProhibitedContentReason(bio);
  if (signupSecurityErr) {
    showToast(signupSecurityErr, '🛡️');
    return;
  }
  const cleanIgSignup = instagramUrl ? safeInstagramUrl(instagramUrl) : '';
  if (instagramUrl && !cleanIgSignup) {
    showToast('Informe um @usuário ou link válido do Instagram (ex.: https://instagram.com/seuusuario).', '🛡️');
    return;
  }

  const submitBtn = document.getElementById('btn-auth-signup-submit');
  if (submitBtn) submitBtn.disabled = true;

  try {
    const passwordHash = await hashPasswordSha256(password);
    const inheritedFollowing = getVisitorFollowing().filter((u) => u && u !== username);

    if (isSupabaseConfigured()) {
      const existing = await fetchPublicProfiles(`username=eq.${encodeURIComponent(username)}&limit=1`);
      if (Array.isArray(existing) && existing.length > 0) {
        showToast('Esse @username já está em uso. Escolha outro!', '⚠️');
        return;
      }

      let token = null;
      let refreshToken = null;
      let userId = '';

      try {
        const signUpData = await supabaseAuthRequest('signup', {
          email,
          password,
          data: { name, username }
        });
        token = signUpData?.access_token || signUpData?.session?.access_token || null;
        refreshToken = signUpData?.refresh_token || signUpData?.session?.refresh_token || null;
        userId = signUpData?.user?.id || signUpData?.id || '';
      } catch (authErr) {
        const msg = String(authErr?.message || '').toLowerCase();
        if (msg.includes('already registered') || msg.includes('already exists')) {
          showToast('Já existe uma conta cadastrada com este e-mail. Use a aba Entrar.', '⚠️');
          switchAuthTab('login');
          return;
        }
        console.warn('Supabase Auth signup fallback para perfil direto da comunidade:', authErr);
      }

      if (!userId) {
        userId = generateId('usr');
      }

      const newProfile = sanitizeProfile({
        name,
        username,
        bio,
        avatarUrl: '',
        instagramUrl,
        readingSetup,
        following: inheritedFollowing
      });

      await supabaseFetch('profile_settings', {
        method: 'POST',
        useUserToken: Boolean(token),
        explicitToken: token || '',
        headers: { Prefer: 'resolution=merge-duplicates' },
        body: JSON.stringify(toDbProfile(newProfile, [], userId, email, passwordHash, []))
      });

      const newAccount = {
        userId,
        email,
        password: '',
        passwordHash,
        profile: newProfile,
        clubs: [],
        books: []
      };

      const existingLocalIdx = (appState.accounts || []).findIndex(
        (a) => a.userId === userId || normalizeUsername(a.profile?.username) === username
      );
      if (existingLocalIdx !== -1) {
        appState.accounts[existingLocalIdx] = newAccount;
      } else {
        appState.accounts.unshift(newAccount);
      }

      setAuthSession({
        userId,
        email,
        username,
        accessToken: token,
        refreshToken,
        mode: 'supabase'
      });

      if (inheritedFollowing.length > 0) setVisitorFollowing([]);
      loadAccountIntoWorkingState(newAccount);
      saveState();
      await applyPendingBookCopyAfterAuth();

      document.getElementById('auth-signup-form').reset();
      closeAuthModal();
      updateAuthHeaderUI();
      renderAll();
      if (isDashboardPage()) {
        pendingAdminAfterAuth = false;
        switchMainView('admin');
      } else if (pendingAdminAfterAuth) {
        pendingAdminAfterAuth = false;
        window.location.href = getDashboardUrl();
        return;
      }
      showToast(`Estante @${username} criada na comunidade com sucesso!`, '🎉');
      return;
    }

    // Modo Local (localStorage)
    if (findLocalAccountByUsername(username)) {
      showToast('Esse @username já está em uso. Escolha outro!', '⚠️');
      return;
    }
    if ((appState.accounts || []).some((a) => String(a.email || '').toLowerCase() === email)) {
      showToast('Já existe uma conta cadastrada com este e-mail.', '⚠️');
      return;
    }

    const newAccount = {
      userId: generateId('usr'),
      email,
      password: '',
      passwordHash,
      profile: sanitizeProfile({
        name,
        username,
        bio,
        avatarUrl: '',
        instagramUrl,
        readingSetup,
        following: inheritedFollowing
      }),
      clubs: [],
      books: []
    };

    if (inheritedFollowing.length > 0) setVisitorFollowing([]);
    appState.accounts.unshift(newAccount);
    setAuthSession({
      userId: newAccount.userId,
      email,
      username: newAccount.profile.username,
      accessToken: null,
      refreshToken: null,
      mode: 'local'
    });
    loadAccountIntoWorkingState(newAccount);
    saveState();
    await applyPendingBookCopyAfterAuth();

    document.getElementById('auth-signup-form').reset();
    closeAuthModal();
    updateAuthHeaderUI();
    renderAll();
    pendingAdminAfterAuth = false;
    switchMainView('admin');
    showToast(`Estante @${newAccount.profile.username} criada! Adicione seus primeiros livros.`, '🎉');
  } catch (err) {
    showToast(`Erro ao criar conta: ${err.message}`, '❌');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
};

window.handleAuthLogout = async function () {
  if (authSession?.mode === 'supabase' && authSession?.accessToken && isSupabaseConfigured()) {
    try {
      await supabaseAuthRequest('logout', null, {
        method: 'POST',
        token: authSession.accessToken
      });
    } catch (_) {
      // Logout local continua mesmo se a chamada remota falhar
    }
  }

  setAuthSession(null);
  pendingAdminAfterAuth = false;
  updateAuthHeaderUI();
  if (typeof renderModalVisitorArea === 'function' && activeModalBookId) {
    renderModalVisitorArea();
  }
  if (!isDashboardPage() && currentMainView === 'admin') {
    switchMainView('public');
  }
  showToast('Você saiu da sua conta.', '👋');
};

window.openMyAdminOrShelf = function () {
  if (!isDashboardPage()) {
    window.location.href = getDashboardUrl();
    return;
  }
  if (!authSession) {
    openAuthModal('login');
    return;
  }
  window.location.href = getPublicShelfUrl(authSession.username || appState?.profile?.username || '');
};

/* ==========================================================================
   NAVEGAÇÃO, ROTEAMENTO (/username & /dashboard), TEMA E RENDERIZAÇÃO
   ========================================================================== */
function isDashboardPage() {
  const path = String(window.location.pathname || '').toLowerCase();
  if (path === '/dashboard' || path.endsWith('/dashboard.html')) return true;
  return Boolean(document.getElementById('view-admin') && !document.getElementById('view-public'));
}

function isPrettyRoutesEnvironment() {
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return false;
  const host = String(window.location.hostname || '').toLowerCase();
  if (!host || host === 'localhost' || host === '127.0.0.1') return false;
  const path = String(window.location.pathname || '').toLowerCase();
  if (path.endsWith('.html')) return false;
  return true;
}

function getDashboardUrl() {
  return isPrettyRoutesEnvironment() ? '/dashboard' : 'dashboard.html';
}

function getPublicShelfUrl(username) {
  const slug = normalizeUsername(username);
  if (isPrettyRoutesEnvironment()) {
    return slug ? `/${encodeURIComponent(slug)}` : '/';
  }
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    return slug ? `index.html?u=${encodeURIComponent(slug)}` : 'index.html';
  }
  return slug ? `https://naminhaestante.com.br/${encodeURIComponent(slug)}` : 'https://naminhaestante.com.br/';
}

function getRequestedUsernameFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const qUser = normalizeUsername(params.get('u'));
    if (qUser) return qUser;
  } catch (_) {}

  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    const path = String(window.location.pathname || '').replace(/^\/+|\/+$/g, '');
    if (path) {
      const firstSeg = path.split('/')[0];
      const lower = firstSeg.toLowerCase();
      if (
        lower &&
        lower !== 'index.html' &&
        lower !== 'shelf-template.html' &&
        lower !== 'dashboard' &&
        lower !== 'dashboard.html' &&
        lower !== 'api' &&
        lower !== 'robots.txt' &&
        lower !== 'sitemap.xml' &&
        !/\.(html|js|css|txt|xml|json|sql|ico|png|jpg|jpeg|webp|svg|gif|map)$/i.test(lower)
      ) {
        const cleanSeg = normalizeUsername(firstSeg);
        if (cleanSeg) return cleanSeg;
      }
    }
  }

  const hash = String(window.location.hash || '');
  if (hash.startsWith('#/') && hash !== '#/admin' && hash !== '#/login' && hash !== '#/signup') {
    return normalizeUsername(hash.slice(2));
  }
  return '';
}

async function loadPublicShelfByUsername(username) {
  const clean = normalizeUsername(username);
  if (!clean) return;

  if (isEditorialVitrine(clean)) {
    await ensureEditorialVitrinesLoaded();
    const vitrineAcc = findLocalAccountByUsername(clean);
    if (vitrineAcc) {
      loadAccountIntoWorkingState(vitrineAcc);
      saveState();
      renderAll();
      return;
    }
  }

  if (isSupabaseConfigured()) {
    await pullFromSupabase({ silent: true, targetUsername: clean });
    return;
  }

  const acc = findLocalAccountByUsername(clean) || getOrCreatePresetShowcaseAccount(clean);
  if (acc) {
    loadAccountIntoWorkingState(acc);
    saveState();
    renderAll();
  }
}

function updateSupabaseBadges() {
  const connected = isSupabaseConfigured();
  const headerPill = document.getElementById('supabase-status-pill');
  const dbBadge = document.getElementById('db-connection-badge');

  if (headerPill) {
    headerPill.classList.add('hidden');
  }
  if (dbBadge) {
    dbBadge.textContent = connected ? 'Sincronização em Nuvem Ativa' : 'Modo Offline';
    dbBadge.className = connected
      ? 'text-xs font-semibold px-3 py-1 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 w-fit'
      : 'text-xs font-semibold px-3 py-1 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 w-fit';
  }
}

window.switchMainView = function (view) {
  const wantAdmin = view === 'admin';

  // Separação estrita de rotas entre vitrine pública (index.html) e /dashboard (dashboard.html)
  if (wantAdmin && !isDashboardPage()) {
    window.location.href = getDashboardUrl();
    return;
  }
  if (!wantAdmin && isDashboardPage()) {
    const targetUser = authSession?.username || appState?.profile?.username || '';
    window.location.href = getPublicShelfUrl(targetUser);
    return;
  }

  if (wantAdmin && !authSession) {
    currentMainView = 'admin';
    updateDashboardAuthGateUI();
    updateAuthHeaderUI();
    refreshIcons();
    return;
  }

  currentMainView = wantAdmin ? 'admin' : 'public';
  const publicEl = document.getElementById('view-public');
  const adminEl = document.getElementById('view-admin');
  const btnPublic = document.getElementById('btn-view-public');
  const btnAdmin = document.getElementById('btn-view-admin');

  if (currentMainView === 'admin') {
    const ownAccount = findLocalAccountById(authSession.userId);
    if (ownAccount && normalizeUsername(appState.profile?.username) !== normalizeUsername(ownAccount.profile?.username)) {
      loadAccountIntoWorkingState(ownAccount);
      saveState();
    }

    if (publicEl) publicEl.classList.add('hidden');
    if (adminEl) adminEl.classList.remove('hidden');
    if (btnPublic) btnPublic.className = 'px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white';
    if (btnAdmin) btnAdmin.className = 'px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 bg-white dark:bg-stone-900 text-stone-900 dark:text-white shadow-sm';
    renderAdminCatalog();
    renderAdminLifeCatalog();
    populateAdminProfileForm();
    renderAdminClubs();
    renderAdminBlockedUsers();

    if (pendingBookToImport) {
      const imported = pendingBookToImport;
      pendingBookToImport = null;
      switchAdminTab('add');
      fillBookFormFromResult(imported);
    }
  } else {
    if (adminEl) adminEl.classList.add('hidden');
    if (publicEl) publicEl.classList.remove('hidden');
    if (btnAdmin) btnAdmin.className = 'px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white';
    if (btnPublic) btnPublic.className = 'px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 bg-white dark:bg-stone-900 text-stone-900 dark:text-white shadow-sm';
    renderPublicShelf();
  }

  updateAuthHeaderUI();
  refreshIcons();
};

window.switchAdminTab = function (tab) {
  currentAdminTab = tab;
  document.querySelectorAll('.admin-tab').forEach((btn) => {
    const isActive = btn.dataset.adminTab === tab;
    btn.className = isActive
      ? 'admin-tab shrink-0 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition flex items-center gap-1.5 bg-amber-600 text-white shadow-sm'
      : 'admin-tab shrink-0 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition flex items-center gap-1.5 bg-stone-100 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700';
  });

  document.querySelectorAll('.admin-panel').forEach((panel) => panel.classList.add('hidden'));
  const target = document.getElementById(`admin-panel-${tab}`);
  if (target) target.classList.remove('hidden');

  if (tab === 'catalog') renderAdminCatalog();
  if (tab === 'life') renderAdminLifeCatalog();
  if (tab === 'club') populateAdminReadingClubForm();
  if (tab === 'profile') {
    populateAdminProfileForm();
    renderAdminClubs();
    renderAdminBlockedUsers();
  }
  if (tab === 'database') {
    const sbUrlEl = document.getElementById('sb-url');
    const sbKeyEl = document.getElementById('sb-key');
    if (sbUrlEl) sbUrlEl.value = appState.supabase.url || '';
    if (sbKeyEl) sbKeyEl.value = appState.supabase.anonKey || '';
    updateSupabaseBadges();
  }

  refreshIcons();
};

window.toggleTheme = function () {
  const root = document.documentElement;
  const isDark = root.classList.toggle('dark');
  localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  updateThemeIcons(isDark);
};

function updateThemeIcons(isDark) {
  const moon = document.getElementById('theme-icon-moon');
  const sun = document.getElementById('theme-icon-sun');
  if (!moon || !sun) return;
  if (isDark) {
    moon.classList.add('hidden');
    sun.classList.remove('hidden');
  } else {
    sun.classList.add('hidden');
    moon.classList.remove('hidden');
  }
}

function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = saved ? saved === 'dark' : prefersDark;
  document.documentElement.classList.toggle('dark', isDark);
  updateThemeIcons(isDark);
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }
}

function showToast(message, icon = '✅') {
  const toast = document.getElementById('toast');
  const iconEl = document.getElementById('toast-icon');
  const msgEl = document.getElementById('toast-message');
  if (!toast || !msgEl) return;

  iconEl.textContent = icon;
  msgEl.textContent = message;
  toast.classList.remove('hidden');

  if (toastTimeout) clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.classList.add('hidden');
  }, 3400);
}

/* ==========================================================================
   VISÃO PÚBLICA: PERFIL, CLUBES E PRATELEIRAS
   ========================================================================== */
function getCleanUsername() {
  return String(appState.profile.username || 'oseunome').replace(/^@+/, '').trim() || 'oseunome';
}

function getShareUrl() {
  const slug = getCleanUsername();
  if (isPrettyRoutesEnvironment()) {
    return `${window.location.origin}/${encodeURIComponent(slug)}`;
  }
  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    return `${window.location.origin}/index.html?u=${encodeURIComponent(slug)}`;
  }
  return `https://naminhaestante.com.br/${encodeURIComponent(slug)}`;
}

function getVisitorFollowing() {
  try {
    const raw = localStorage.getItem(VISITOR_FOLLOWING_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? [...new Set(list.map(normalizeUsername).filter(Boolean))] : [];
  } catch (_) {
    return [];
  }
}

function setVisitorFollowing(list = []) {
  try {
    const clean = [...new Set((Array.isArray(list) ? list : []).map(normalizeUsername).filter(Boolean))];
    localStorage.setItem(VISITOR_FOLLOWING_KEY, JSON.stringify(clean));
  } catch (_) {}
}

function getActiveFollowingList() {
  if (authSession?.userId) {
    const ownAcc = findLocalAccountById(authSession.userId);
    const ownSlug = normalizeUsername(ownAcc?.profile?.username || authSession.username);
    const list = Array.isArray(ownAcc?.profile?.following) ? ownAcc.profile.following : [];
    return [...new Set(list.map(normalizeUsername).filter((u) => u && u !== ownSlug))];
  }
  return getVisitorFollowing();
}

function isFollowingUser(targetUsername) {
  const slug = normalizeUsername(targetUsername);
  if (!slug) return false;
  return getActiveFollowingList().includes(slug);
}

function getFollowingListForUser(username) {
  const slug = normalizeUsername(username);
  if (!slug) return [];
  const acc = findLocalAccountByUsername(slug);
  if (!acc) return [];
  const list = Array.isArray(acc.profile?.following) ? acc.profile.following : [];
  return [...new Set(list.map(normalizeUsername).filter((u) => u && u !== slug))];
}

function getFollowersListForUser(username) {
  const targetSlug = normalizeUsername(username);
  if (!targetSlug) return [];
  const followers = [];
  for (const acc of (appState?.accounts || [])) {
    const followerSlug = normalizeUsername(acc?.profile?.username);
    if (!followerSlug || followerSlug === targetSlug) continue;
    const list = Array.isArray(acc?.profile?.following) ? acc.profile.following : [];
    if (list.map(normalizeUsername).includes(targetSlug)) {
      followers.push(followerSlug);
    }
  }
  if (!authSession?.userId && getVisitorFollowing().includes(targetSlug)) {
    followers.push('visitante');
  }
  return followers;
}

window.toggleFollowUser = async function (targetUsername, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const targetSlug = normalizeUsername(targetUsername || getCleanUsername());
  if (!targetSlug) return;

  if (authSession?.userId) {
    const ownAcc = findLocalAccountById(authSession.userId);
    const ownSlug = normalizeUsername(ownAcc?.profile?.username || authSession.username);
    if (ownSlug && targetSlug === ownSlug) {
      showToast('Você já é o(a) dono(a) desta estante! 😉', 'ℹ️');
      return;
    }

    if (!ownAcc) return;
    const currentList = getActiveFollowingList();
    const already = currentList.includes(targetSlug);
    const nextList = already
      ? currentList.filter((u) => u !== targetSlug)
      : [...currentList, targetSlug];

    ownAcc.profile = sanitizeProfile({
      ...ownAcc.profile,
      following: nextList
    });

    if (normalizeUsername(appState.profile?.username) === ownSlug) {
      appState.profile.following = [...ownAcc.profile.following];
    }

    saveState();
    renderAll();
    showToast(
      already ? `Você deixou de seguir @${targetSlug}.` : `Agora você segue @${targetSlug}! 🌟`,
      already ? '👋' : '⭐'
    );
    if (isSupabaseConfigured()) {
      await syncSpecificProfileInBackground(ownAcc);
    }
    return;
  }

  // Visitante ainda não logado: salva localmente neste navegador
  const currentVisitorList = getVisitorFollowing();
  const already = currentVisitorList.includes(targetSlug);
  const nextVisitorList = already
    ? currentVisitorList.filter((u) => u !== targetSlug)
    : [...currentVisitorList, targetSlug];

  setVisitorFollowing(nextVisitorList);
  renderAll();
  showToast(
    already
      ? `Você deixou de seguir @${targetSlug}.`
      : `Agora você segue @${targetSlug}! Crie uma conta para sincronizar.`,
    already ? '👋' : '⭐'
  );
};

window.scrollToCommunityDirectory = function () {
  const section = document.getElementById('public-profiles-section');
  if (section) {
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
};

window.openFollowingInDirectory = function () {
  platformSearchScope = 'following';
  renderPublicProfilesDirectory();
  refreshIcons();
  const section = document.getElementById('public-profiles-section');
  if (section) {
    section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
};

function updateStructuredDataJsonLd() {
  const el = document.getElementById('structured-data-jsonld');
  if (!el || !appState?.profile) return;

  const p = appState.profile;
  const cleanUser = getCleanUsername();
  const shelfUrl = getShareUrl();
  const baseOrigin = (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    ? window.location.origin
    : 'https://naminhaestante.com.br';
  const avatarHttp = /^https?:\/\//i.test(String(p.avatarUrl || '')) ? p.avatarUrl : undefined;
  const validIg = safeInstagramUrl(p.instagramUrl);
  const sameAs = validIg ? [validIg] : [];

  const bookItems = (appState.books || []).slice(0, 24).map((b, idx) => {
    const bookNode = {
      '@type': 'Book',
      name: b.title || '',
      author: {
        '@type': 'Person',
        name: b.author || ''
      },
      ...(b.isbn ? { isbn: b.isbn } : {}),
      ...(/^https?:\/\//i.test(String(b.coverUrl || '')) ? { image: b.coverUrl } : {}),
      ...(b.synopsis ? { description: b.synopsis } : {})
    };
    if (Number(b.rating) > 0) {
      bookNode.review = {
        '@type': 'Review',
        author: { '@type': 'Person', name: p.name || cleanUser },
        ...(b.review ? { reviewBody: b.review } : {}),
        reviewRating: {
          '@type': 'Rating',
          ratingValue: Number(b.rating),
          bestRating: 5,
          worstRating: 1
        }
      };
    }
    return {
      '@type': 'ListItem',
      position: idx + 1,
      item: bookNode
    };
  });

  const graph = [
    {
      '@type': 'ProfilePage',
      '@id': `${shelfUrl}#profilepage`,
      url: shelfUrl,
      name: `${p.name || cleanUser} (@${cleanUser}) — Na Minha Estante`,
      description: p.bio || `Estante literária de ${p.name || cleanUser} no Na Minha Estante.`,
      isPartOf: {
        '@type': 'WebSite',
        name: 'Na Minha Estante',
        url: baseOrigin
      },
      mainEntity: {
        '@type': 'Person',
        '@id': `${shelfUrl}#person`,
        name: p.name || cleanUser,
        alternateName: `@${cleanUser}`,
        description: p.bio || '',
        url: shelfUrl,
        ...(avatarHttp ? { image: avatarHttp } : {}),
        ...(sameAs.length > 0 ? { sameAs } : {})
      }
    }
  ];

  if (bookItems.length > 0) {
    graph.push({
      '@type': 'ItemList',
      name: `Livros na estante de @${cleanUser}`,
      numberOfItems: bookItems.length,
      itemListElement: bookItems
    });
  }

  el.textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': graph
  });
}

function renderPublicProfile() {
  const p = appState.profile;
  const cleanUser = getCleanUsername();

  const routeEl = document.getElementById('header-route-preview');
  const nameEl = document.getElementById('profile-name');
  const badgeEl = document.getElementById('profile-username-badge');
  const bioEl = document.getElementById('profile-bio');
  const activeOwnerAcc = findLocalAccountByUsername(cleanUser);
  const isVitrine = isEditorialVitrine(activeOwnerAcc || cleanUser);
  const editorialBadgeEl = document.getElementById('profile-editorial-badge');
  if (editorialBadgeEl) {
    editorialBadgeEl.classList.toggle('hidden', !isVitrine);
  }
  const demoNoticeEl = document.getElementById('profile-demo-notice');
  if (demoNoticeEl) {
    demoNoticeEl.classList.toggle('hidden', isVitrine || !isDemoAccount(activeOwnerAcc));
  }
  if (routeEl) routeEl.textContent = isPrettyRoutesEnvironment() ? `/${cleanUser}` : `/?u=${cleanUser}`;
  if (nameEl) nameEl.textContent = p.name || 'Leitor(a)';
  if (badgeEl) badgeEl.textContent = `@${cleanUser}`;
  if (bioEl) bioEl.textContent = p.bio || '';

  if (!nameEl) {
    updateStructuredDataJsonLd();
    return;
  }

  const followersCount = getFollowersListForUser(cleanUser).length;
  const followingCount = getFollowingListForUser(cleanUser).length;
  const booksTotalCount = (appState.books || []).length;

  const followersEl = document.getElementById('profile-followers-count');
  const followersLabelEl = document.getElementById('profile-followers-label');
  const followingEl = document.getElementById('profile-following-count');
  const booksCountEl = document.getElementById('profile-books-total-count');
  const booksLabelEl = document.getElementById('profile-books-total-label');
  if (followersEl) followersEl.textContent = String(followersCount);
  if (followersLabelEl) followersLabelEl.textContent = followersCount === 1 ? 'seguidor' : 'seguidores';
  if (followingEl) followingEl.textContent = String(followingCount);
  if (booksCountEl) booksCountEl.textContent = String(booksTotalCount);
  if (booksLabelEl) booksLabelEl.textContent = booksTotalCount === 1 ? 'livro' : 'livros';

  const lifeBooksCount = Array.isArray(p.lifeCatalog) ? p.lifeCatalog.length : 0;
  const lifePillEl = document.getElementById('profile-life-books-pill');
  const lifePillCountEl = document.getElementById('profile-life-books-count');
  if (lifePillEl && lifePillCountEl) {
    lifePillCountEl.textContent = String(lifeBooksCount);
    lifePillEl.classList.toggle('hidden', lifeBooksCount === 0);
  }

  const setupBadgeEl = document.getElementById('profile-reading-setup-badge');
  if (setupBadgeEl) {
    const setupMeta = getReadingSetupMeta(p.readingSetup);
    if (setupMeta) {
      setupBadgeEl.href = setupMeta.href;
      setupBadgeEl.innerHTML = `<span>${escapeHtml(setupMeta.label)}</span><span class="opacity-70">↗</span>`;
      setupBadgeEl.classList.remove('hidden');
    } else {
      setupBadgeEl.classList.add('hidden');
      setupBadgeEl.href = '#';
    }
  }

  const followBtn = document.getElementById('btn-follow-active-profile');
  if (followBtn) {
    const isOwnProfile = Boolean(authSession?.userId && normalizeUsername(authSession.username) === cleanUser);
    if (isOwnProfile) {
      followBtn.classList.add('hidden');
    } else {
      const followingNow = isFollowingUser(cleanUser);
      followBtn.classList.remove('hidden');
      followBtn.className = followingNow
        ? 'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700 text-xs sm:text-sm font-bold shadow-sm transition'
        : 'inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-stone-950 text-xs sm:text-sm font-bold shadow-sm transition';
      followBtn.innerHTML = followingNow
        ? '<span>✓</span><span>Seguindo</span>'
        : '<span>➕</span><span>Seguir Estante</span>';
    }
  }

  const avatarEl = document.getElementById('profile-avatar');
  avatarEl.dataset.fallbackApplied = '';
  avatarEl.onerror = function () {
    handleAvatarError(this, p.name, cleanUser);
  };
  avatarEl.src = safeUrl(p.avatarUrl, '') || buildCreativeAvatarDataUri(p.name, cleanUser);

  const igLink = document.getElementById('profile-instagram-link');
  const validIg = safeInstagramUrl(p.instagramUrl);
  if (validIg) {
    igLink.href = validIg;
    igLink.rel = 'noopener noreferrer nofollow ugc';
    igLink.classList.remove('hidden');
  } else {
    igLink.href = '#';
    igLink.classList.add('hidden');
  }

  // Clubes que Participo
  const clubsContainer = document.getElementById('clubs-container');
  const clubsCount = document.getElementById('clubs-count-label');
  const clubs = appState.clubs || [];
  clubsCount.textContent = `${clubs.length} ${clubs.length === 1 ? 'clube ativo' : 'clubes ativos'}`;

  if (clubs.length === 0) {
    clubsContainer.innerHTML = '<p class="text-xs text-stone-400 italic">Nenhum clube adicionado ainda. Adicione no Painel Admin.</p>';
  } else {
    clubsContainer.innerHTML = clubs.map((club) => {
      const link = safeClubLinkUrl(club.meta);
      const showMetaText = Boolean(club.meta && !link && !looksLikeUrlText(club.meta));
      const metaBadge = showMetaText
        ? `<span class="text-[11px] font-medium text-amber-700/80 dark:text-amber-300/80 border-l border-amber-300/60 dark:border-amber-700/60 pl-2">${escapeHtml(club.meta)}</span>`
        : '';

      const inner = `
        <span class="text-base leading-none">${escapeHtml(club.emoji || '📚')}</span>
        <span class="font-semibold text-xs sm:text-sm text-stone-800 dark:text-stone-100">${escapeHtml(club.name)}</span>
        ${metaBadge}
      `;

      if (link) {
        return `<a href="${escapeHtml(link)}" target="_blank" rel="noopener noreferrer nofollow ugc"
          class="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-paper-100 hover:bg-amber-100/70 dark:bg-stone-800 dark:hover:bg-stone-700 border border-paper-200 dark:border-stone-700 transition shadow-2xs">
          ${inner}
          <i data-lucide="external-link" class="w-3 h-3 text-stone-400"></i>
        </a>`;
      }
      return `<span class="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-paper-100 dark:bg-stone-800 border border-paper-200 dark:border-stone-700 shadow-2xs">
        ${inner}
      </span>`;
    }).join('');
  }

  updateStructuredDataJsonLd();
}

window.setShelfFilter = function (filter) {
  currentShelfFilter = filter;
  renderPublicShelf();
};

window.handlePublicSearch = function (term) {
  publicSearchTerm = String(term || '');
  const clearBtn = document.getElementById('btn-clear-public-search');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', publicSearchTerm.trim().length === 0);
  }
  renderPublicShelf();
};

window.clearPublicSearch = function () {
  const input = document.getElementById('public-search-input');
  if (input) input.value = '';
  handlePublicSearch('');
};

window.resetPublicFilters = function () {
  currentShelfFilter = 'all';
  clearPublicSearch();
};

function getCommentsCountForBook(bookId) {
  return (appState.comments || []).filter(
    (c) => c.bookId === bookId && !isHandleBlockedOnShelf(c.authorHandle, appState.profile)
  ).length;
}

function normalizeSearchText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function getBookSearchableText(book) {
  const shelfKeywords =
    book.shelf === 'reading'
      ? 'lendo agora leitura atual em andamento'
      : book.shelf === 'read'
        ? 'ja lidos recomendados lido resenha'
        : 'quero ler lista de desejos wishlist';
  const ratingKeywords = Number(book.rating) > 0 ? `${book.rating} estrelas` : '';
  const superKeywords = book.superIndico ? 'super indico superindico destaque favorito' : '';
  return normalizeSearchText([
    book.title,
    book.author,
    book.bookTag,
    book.synopsis,
    book.review,
    book.isbn,
    shelfKeywords,
    ratingKeywords,
    superKeywords
  ].join(' '));
}

function getAccountSearchableText(acc, comments = []) {
  const p = acc.profile || {};
  const clubsText = (acc.clubs || []).map((c) => `${c.name || ''} ${c.meta || ''}`).join(' ');
  const books = acc.books || [];
  const bookIds = new Set(books.map((b) => b.id));
  const booksText = books.map((b) => getBookSearchableText(b)).join(' ');
  const commentsText = comments
    .filter((c) => bookIds.has(c.bookId))
    .map((c) => `${c.authorName || ''} ${c.authorHandle || ''} ${c.text || ''}`)
    .join(' ');

  return normalizeSearchText([
    p.name,
    p.username,
    `@${p.username || ''}`,
    p.bio,
    clubsText,
    booksText,
    commentsText
  ].join(' '));
}

function updatePlatformSearchControlsUI() {
  const input = document.getElementById('platform-search-input');
  if (input && input.value !== platformSearchTerm) {
    input.value = platformSearchTerm;
  }

  const clearBtn = document.getElementById('btn-clear-platform-search');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', platformSearchTerm.trim().length === 0);
  }

  document.querySelectorAll('.platform-scope-tab').forEach((btn) => {
    const active = btn.dataset.scope === platformSearchScope;
    btn.className = active
      ? 'platform-scope-tab shrink-0 px-3 py-1.5 rounded-xl text-xs font-semibold transition bg-stone-900 text-white dark:bg-amber-500 dark:text-stone-950 shadow-sm'
      : 'platform-scope-tab shrink-0 px-3 py-1.5 rounded-xl text-xs font-semibold transition bg-stone-100/80 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700';
  });

  const activeTopicNorm = normalizeSearchText(platformSearchTerm);
  document.querySelectorAll('.platform-topic-chip').forEach((btn) => {
    const chipTopic = normalizeSearchText(btn.dataset.topic || '');
    const active = chipTopic === activeTopicNorm;
    btn.className = active
      ? 'platform-topic-chip shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition bg-amber-100 dark:bg-amber-950/60 border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 shadow-2xs'
      : 'platform-topic-chip shrink-0 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition bg-paper-100 dark:bg-stone-800 border-paper-200 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-amber-50 dark:hover:bg-stone-700';
  });
}

window.handlePlatformSearch = function (term) {
  platformSearchTerm = String(term || '');
  if (normalizeSearchText(platformSearchTerm) !== lastPlatformExternalQuery) {
    lastPlatformExternalResults = [];
    platformExternalLoading = false;
    platformExternalError = '';
  }
  renderPublicProfilesDirectory();
  refreshIcons();
};

window.clearPlatformSearch = function () {
  platformSearchTerm = '';
  lastPlatformExternalQuery = '';
  lastPlatformExternalResults = [];
  platformExternalLoading = false;
  platformExternalError = '';
  const input = document.getElementById('platform-search-input');
  if (input) input.value = '';
  renderPublicProfilesDirectory();
  refreshIcons();
};

window.setPlatformSearchScope = function (scope) {
  platformSearchScope = ['all', 'following', 'users', 'books', 'topics'].includes(scope) ? scope : 'all';
  renderPublicProfilesDirectory();
  refreshIcons();
};

window.applyPlatformTopicChip = function (topic) {
  platformSearchTerm = String(topic || '');
  const input = document.getElementById('platform-search-input');
  if (input) input.value = platformSearchTerm;
  renderPublicProfilesDirectory();
  refreshIcons();
};

window.openUserBookFromGlobalSearch = function (username, bookId) {
  const acc = findLocalAccountByUsername(username);
  if (!acc) return;

  loadAccountIntoWorkingState(acc);
  saveState();

  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    try {
      const nextUrl = isPrettyRoutesEnvironment()
        ? `${window.location.origin}/${encodeURIComponent(acc.profile.username)}`
        : (() => {
            const u = new URL(window.location.href);
            u.searchParams.set('u', acc.profile.username);
            return u.toString();
          })();
      window.history.replaceState(null, '', nextUrl);
    } catch (_) {}
  }

  renderAll();
  openBookModal(bookId);
};

window.openProfileAndScroll = function (username) {
  selectPublicProfile(username);
};

function renderPlatformSearchResults(accounts, qNorm, filteredAccounts = null) {
  const container = document.getElementById('platform-search-results');
  if (!container) return;

  const shouldShow =
    Boolean(qNorm) || platformSearchScope === 'books' || platformSearchScope === 'topics';

  if (!shouldShow) {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }

  container.classList.remove('hidden');

  const showUsers = Boolean(qNorm) && (platformSearchScope === 'all' || platformSearchScope === 'users' || platformSearchScope === 'following');
  const showBooks = platformSearchScope === 'all' || platformSearchScope === 'books';
  const showTopics = platformSearchScope === 'all' || platformSearchScope === 'topics';

  const matchedUsers = showUsers
    ? (Array.isArray(filteredAccounts)
        ? filteredAccounts
        : accounts.filter((acc) => getAccountSearchableText(acc, appState.comments || []).includes(qNorm)))
    : [];

  // Agrega livros de todas as pessoas cadastradas
  const matchedBooks = [];
  const bookOwnerMap = new Map();

  for (const acc of accounts) {
    const ownerName = acc.profile?.name || 'Leitor(a)';
    const ownerUsername = normalizeUsername(acc.profile?.username) || 'oseunome';
    for (const book of (acc.books || [])) {
      bookOwnerMap.set(book.id, { book, ownerName, ownerUsername });
      if (!showBooks) continue;
      const haystack = `${getBookSearchableText(book)} ${normalizeSearchText(ownerName)} ${normalizeSearchText(ownerUsername)}`;
      if (!qNorm || haystack.includes(qNorm)) {
        matchedBooks.push({ book, ownerName, ownerUsername });
      }
    }
  }

  // Agrega clubes de leitura & assuntos
  const matchedClubs = [];
  const matchedComments = [];

  if (showTopics) {
    for (const acc of accounts) {
      const ownerName = acc.profile?.name || 'Leitor(a)';
      const ownerUsername = normalizeUsername(acc.profile?.username) || 'oseunome';
      for (const club of (acc.clubs || [])) {
        const clubHaystack = normalizeSearchText(`${club.name || ''} ${club.meta || ''} ${ownerName} @${ownerUsername}`);
        if (!qNorm || clubHaystack.includes(qNorm)) {
          matchedClubs.push({ club, ownerName, ownerUsername });
        }
      }
    }

    for (const c of (appState.comments || [])) {
      const ref = bookOwnerMap.get(c.bookId);
      if (!ref) continue;
      const commentHaystack = normalizeSearchText(
        `${c.text || ''} ${c.authorName || ''} ${c.authorHandle || ''} ${ref.book.title || ''} ${ref.book.author || ''} @${ref.ownerUsername}`
      );
      if (!qNorm || commentHaystack.includes(qNorm)) {
        matchedComments.push({
          comment: c,
          book: ref.book,
          ownerName: ref.ownerName,
          ownerUsername: ref.ownerUsername
        });
      }
    }
  }

  const sectionsHtml = [];

  if (showUsers && matchedUsers.length > 0) {
    const userCardsHtml = matchedUsers.slice(0, 8).map((acc) => {
      const p = acc.profile || {};
      const slug = normalizeUsername(p.username) || 'oseunome';
      const bookCount = Array.isArray(acc.books) ? acc.books.length : 0;
      const avatarSrc = safeUrl(p.avatarUrl, '') || buildCreativeAvatarDataUri(p.name || slug, slug, { compact: true });
      const avatarHtml = `<img src="${escapeHtml(avatarSrc)}" alt="${escapeHtml(p.name || slug)}" onerror="handleAvatarError(this, '${escapeHtml(p.name || slug)}', '${escapeHtml(slug)}')" class="w-10 h-10 rounded-full object-cover shrink-0 bg-stone-200 dark:bg-stone-700" />`;
      return `
        <button type="button" onclick="selectPublicProfile('${escapeHtml(slug)}')"
          class="flex items-center gap-3 p-2.5 rounded-2xl bg-paper-50 hover:bg-amber-50/70 dark:bg-stone-800/60 dark:hover:bg-stone-800 border border-stone-200/80 dark:border-stone-700/80 text-left transition min-w-0">
          ${avatarHtml}
          <div class="min-w-0 flex-1">
            <p class="font-serif font-bold text-sm text-stone-900 dark:text-white truncate">${escapeHtml(p.name || slug)}</p>
            <p class="text-[11px] font-semibold text-amber-700 dark:text-amber-400 truncate">@${escapeHtml(slug)} • ${bookCount} ${bookCount === 1 ? 'livro' : 'livros'}</p>
          </div>
          <span class="text-[11px] font-bold text-stone-500 dark:text-stone-300 shrink-0">Abrir →</span>
        </button>
      `;
    }).join('');

    sectionsHtml.push(`
      <div class="space-y-2.5">
        <h3 class="text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 flex items-center gap-1.5">
          <span>👤</span>
          <span>Leitores / Perfis encontrados (${matchedUsers.length})</span>
        </h3>
        <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">${userCardsHtml}</div>
      </div>
    `);
  }

  if (showBooks) {
    const rawTerm = platformSearchTerm.trim();
    const booksHtml = matchedBooks.length > 0
      ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          ${matchedBooks.map(({ book, ownerName, ownerUsername }) => {
            const coverSrc = safeUrl(book.coverUrl, '') || buildFallbackCoverDataUri(book.title, book.author);
            const shelfMeta = getShelfMeta(book.shelf);
            const amazonHref = buildAmazonUrl(book);
            return `
              <div class="flex gap-3 p-3 rounded-2xl bg-paper-50 dark:bg-stone-800/60 border border-stone-200/80 dark:border-stone-700/80 items-start">
                <button type="button" onclick="openUserBookFromGlobalSearch('${escapeHtml(ownerUsername)}', '${escapeHtml(book.id)}')"
                  class="w-14 aspect-[2/3] rounded-lg overflow-hidden shadow-sm shrink-0 bg-stone-200 dark:bg-stone-700">
                  <img src="${escapeHtml(coverSrc)}" alt="${escapeHtml(book.title)}"
                    ${renderBookCoverImgAttrs(book)}
                    class="w-full h-full object-cover" />
                </button>
                <div class="flex-1 min-w-0 space-y-1.5">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${shelfMeta.badgeClass}">
                      ${escapeHtml(shelfMeta.label)}
                    </span>
                    ${Number(book.rating) > 0 ? renderStars(book.rating, 'w-3 h-3') : ''}
                  </div>
                  <div>
                    <h4 onclick="openUserBookFromGlobalSearch('${escapeHtml(ownerUsername)}', '${escapeHtml(book.id)}')"
                      class="cursor-pointer font-serif font-bold text-sm text-stone-900 dark:text-white hover:text-terracotta-600 dark:hover:text-amber-400 transition line-clamp-1">
                      ${escapeHtml(book.title)}
                    </h4>
                    <p class="text-xs text-stone-500 dark:text-stone-400 truncate">${escapeHtml(book.author)}</p>
                  </div>
                  <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <button type="button" onclick="openProfileAndScroll('${escapeHtml(ownerUsername)}')"
                      class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-[11px] font-semibold text-stone-700 dark:text-stone-200 hover:border-amber-400 transition">
                      <span>👤</span>
                      <span>@${escapeHtml(ownerUsername)}</span>
                    </button>
                    <button type="button" onclick="openUserBookFromGlobalSearch('${escapeHtml(ownerUsername)}', '${escapeHtml(book.id)}')"
                      class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-stone-900 hover:bg-stone-800 dark:bg-stone-700 dark:hover:bg-stone-600 text-white text-[11px] font-semibold transition">
                      Ver Livro
                    </button>
                    <a href="${escapeHtml(amazonHref)}" target="_blank" rel="noopener noreferrer"
                      class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-stone-950 text-[11px] font-bold transition">
                      Amazon
                    </a>
                  </div>
                </div>
              </div>
            `;
          }).join('')}
        </div>`
      : `<p class="text-xs text-stone-500 dark:text-stone-400 italic">Nenhum livro ou autor encontrado nas estantes para essa busca.</p>`;

    const externalDiscoveryHtml = rawTerm.length >= 2
      ? `<div class="p-4 rounded-2xl bg-gradient-to-br from-amber-50/80 via-paper-50 to-white dark:from-amber-950/30 dark:via-stone-900 dark:to-stone-900 border border-amber-200/80 dark:border-amber-800/50 space-y-3">
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <h4 class="text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                <span>🔎</span>
                <span>Buscar mais livros e capas na Amazon / Catálogo Global</span>
              </h4>
              <p class="text-[11px] text-stone-600 dark:text-stone-300 mt-0.5">
                Pesquise qualquer título, autor, ISBN ou link da Amazon com capa em alta definição e opção de salvar na sua estante.
              </p>
            </div>
            <div class="flex flex-wrap items-center gap-2 shrink-0">
              <button type="button" onclick="searchExternalBooksForPlatform()"
                class="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs transition inline-flex items-center gap-1.5">
                <i data-lucide="search" class="w-3.5 h-3.5"></i>
                <span>Buscar "${escapeHtml(rawTerm)}" no Catálogo</span>
              </button>
              <a href="${escapeHtml(buildAmazonUrl({ title: rawTerm }))}" target="_blank" rel="noopener noreferrer"
                class="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-stone-950 text-xs font-bold transition inline-flex items-center gap-1">
                <i data-lucide="shopping-bag" class="w-3.5 h-3.5"></i>
                <span>Ver na Amazon</span>
              </a>
            </div>
          </div>
          <div id="platform-external-search-results" class="space-y-2.5"></div>
        </div>`
      : '';

    sectionsHtml.push(`
      <div class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <h3 class="text-xs font-bold uppercase tracking-wider text-stone-600 dark:text-stone-300 flex items-center gap-1.5">
            <span>📚</span>
            <span>Livros &amp; Autores nas Estantes (${matchedBooks.length})</span>
          </h3>
        </div>
        ${booksHtml}
        ${externalDiscoveryHtml}
      </div>
    `);
  }

  if (showTopics) {
    const clubsHtml = matchedClubs.length > 0
      ? `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          ${matchedClubs.map(({ club, ownerName, ownerUsername }) => {
            const clubLink = safeClubLinkUrl(club.meta);
            const metaText = club.meta && !clubLink && !looksLikeUrlText(club.meta) ? club.meta : '';
            return `
              <button type="button" onclick="openProfileAndScroll('${escapeHtml(ownerUsername)}')"
                class="text-left p-3 rounded-2xl bg-paper-50 hover:bg-white dark:bg-stone-800/60 dark:hover:bg-stone-800 border border-stone-200/80 dark:border-stone-700/80 transition flex items-center justify-between gap-3">
                <div class="flex items-center gap-2.5 min-w-0">
                  <span class="w-9 h-9 rounded-xl bg-amber-100/80 dark:bg-amber-950/60 flex items-center justify-center text-base shrink-0">${escapeHtml(club.emoji || '📚')}</span>
                  <div class="min-w-0">
                    <p class="font-semibold text-xs sm:text-sm text-stone-900 dark:text-white truncate">${escapeHtml(club.name)}</p>
                    <p class="text-[11px] text-stone-500 dark:text-stone-400 truncate">
                      ${metaText ? `${escapeHtml(metaText)} • ` : ''}por @${escapeHtml(ownerUsername)} (${escapeHtml(ownerName)})
                    </p>
                  </div>
                </div>
                <span class="shrink-0 text-[11px] font-bold text-amber-700 dark:text-amber-400">Ver →</span>
              </button>
            `;
          }).join('')}
        </div>`
      : '';

    const commentsHtml = matchedComments.length > 0
      ? `<div class="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          ${matchedComments.map(({ comment, book, ownerUsername }) => `
            <div class="p-3 rounded-2xl bg-stone-50 dark:bg-stone-800/60 border border-stone-200/70 dark:border-stone-700/70 space-y-1.5">
              <div class="flex items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="font-bold text-stone-900 dark:text-white truncate">${escapeHtml(comment.authorName)}</span>
                  ${comment.authorHandle ? `<span class="text-amber-700 dark:text-amber-400 font-medium truncate">${escapeHtml(comment.authorHandle)}</span>` : ''}
                </div>
                ${Number(comment.rating) > 0 ? renderStars(comment.rating, 'w-3 h-3') : ''}
              </div>
              <p class="text-xs text-stone-600 dark:text-stone-300 line-clamp-2">"${escapeHtml(comment.text)}"</p>
              <div class="flex items-center justify-between gap-2 pt-0.5 text-[11px]">
                <span class="text-stone-500 dark:text-stone-400 truncate">Em <strong>${escapeHtml(book.title)}</strong> (@${escapeHtml(ownerUsername)})</span>
                <button type="button" onclick="openUserBookFromGlobalSearch('${escapeHtml(ownerUsername)}', '${escapeHtml(book.id)}')"
                  class="shrink-0 font-bold text-amber-700 dark:text-amber-400 hover:underline">
                  Ir para discussão
                </button>
              </div>
            </div>
          `).join('')}
        </div>`
      : '';

    const emptyTopics = matchedClubs.length === 0 && matchedComments.length === 0
      ? '<p class="text-xs text-stone-500 dark:text-stone-400 italic">Nenhum clube de leitura, comentário ou assunto encontrado para essa busca.</p>'
      : '';

    sectionsHtml.push(`
      <div class="space-y-3">
        <h3 class="text-xs font-bold uppercase tracking-wider text-stone-600 dark:text-stone-300 flex items-center gap-1.5">
          <span>🏅</span>
          <span>Clubes de Leitura, Comentários &amp; Assuntos (${matchedClubs.length + matchedComments.length})</span>
        </h3>
        ${clubsHtml}
        ${commentsHtml}
        ${emptyTopics}
      </div>
    `);
  }

  container.innerHTML = sectionsHtml.join('');
  renderPlatformExternalResultsList();
}

function renderPlatformExternalResultsList() {
  const extEl = document.getElementById('platform-external-search-results');
  if (!extEl) return;

  if (platformExternalLoading) {
    extEl.innerHTML = '<p class="text-xs text-amber-800 dark:text-amber-300 font-medium">🔎 Buscando capas na Amazon, Apple Books BR, Google Books e Open Library...</p>';
    return;
  }

  if (platformExternalError) {
    extEl.innerHTML = `<p class="text-xs text-rose-600 dark:text-rose-400">${escapeHtml(platformExternalError)}</p>`;
    return;
  }

  if (normalizeSearchText(platformSearchTerm) !== lastPlatformExternalQuery || lastPlatformExternalResults.length === 0) {
    extEl.innerHTML = '';
    return;
  }

  extEl.innerHTML = `
    <div class="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
      ${lastPlatformExternalResults.map((book, idx) => {
        const thumb = safeUrl(book.thumbnail, '') || buildFallbackCoverDataUri(book.title, book.author);
        const amazonHref = buildAmazonUrl(book);
        return `
          <div class="flex gap-3 p-3 rounded-2xl bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-700/80 items-start shadow-2xs">
            <img src="${escapeHtml(thumb)}" alt="${escapeHtml(book.title)}"
              ${renderBookCoverImgAttrs(book, `platform-ext-cover-${idx}`)}
              class="w-14 aspect-[2/3] rounded-lg object-cover shadow-sm shrink-0 bg-stone-200 dark:bg-stone-700" />
            <div class="flex-1 min-w-0 space-y-1.5">
              <div class="flex items-start justify-between gap-2">
                <h5 class="font-serif font-bold text-sm text-stone-900 dark:text-white line-clamp-1">${escapeHtml(book.title)}</h5>
                <span class="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">${escapeHtml(book.source || 'Catálogo')}</span>
              </div>
              <p class="text-xs text-stone-500 dark:text-stone-400 truncate">${escapeHtml(book.author)}${book.publishedDate ? ` • ${escapeHtml(String(book.publishedDate).slice(0, 4))}` : ''}</p>
              <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
                <a href="${escapeHtml(amazonHref)}" target="_blank" rel="noopener noreferrer"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-stone-950 text-[11px] font-bold transition">
                  Comprar na Amazon
                </a>
                <button type="button" onclick="addExternalBookToMyShelf(${idx})"
                  class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-forest-600 hover:bg-forest-700 text-white text-[11px] font-semibold transition">
                  ➕ Adicionar à Minha Estante
                </button>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

window.searchExternalBooksForPlatform = async function () {
  const rawTerm = (document.getElementById('platform-search-input')?.value || platformSearchTerm || '').trim();
  if (rawTerm.length < 2) {
    showToast('Digite pelo menos 2 caracteres para buscar no catálogo global.', 'ℹ️');
    return;
  }

  platformSearchTerm = rawTerm;
  if (platformSearchScope === 'users' || platformSearchScope === 'topics') {
    platformSearchScope = 'all';
  }

  const seq = ++platformExternalSearchSeq;
  lastPlatformExternalQuery = normalizeSearchText(rawTerm);
  lastPlatformExternalResults = [];
  platformExternalLoading = true;
  platformExternalError = '';
  renderPublicProfilesDirectory();
  refreshIcons();

  try {
    const { books } = await searchBooksMultiSource(rawTerm);
    if (seq !== platformExternalSearchSeq) return;

    const limited = books.slice(0, 6);
    lastPlatformExternalResults = limited;
    platformExternalLoading = false;

    if (limited.length === 0) {
      platformExternalError = 'Nenhum resultado encontrado nas bases externas. Tente outro título, autor, ISBN ou link da Amazon.';
    }

    renderPlatformExternalResultsList();
    refreshIcons();

    if (limited.length > 0) {
      void resolveBestCoversForResults(limited, (idx, resolvedUrl) => {
        if (seq !== platformExternalSearchSeq || !lastPlatformExternalResults[idx] || !resolvedUrl) return;
        lastPlatformExternalResults[idx].thumbnail = resolvedUrl;
        const imgEl = document.getElementById(`platform-ext-cover-${idx}`);
        if (imgEl) {
          imgEl.dataset.fallbackApplied = '1';
          imgEl.dataset.healingApplied = '1';
          imgEl.src = resolvedUrl;
        }
      });
    }
  } catch (err) {
    if (seq !== platformExternalSearchSeq) return;
    platformExternalLoading = false;
    platformExternalError = `Erro ao consultar catálogo global: ${err.message}`;
    renderPlatformExternalResultsList();
  }
};

window.addExternalBookToMyShelf = function (index) {
  const picked = lastPlatformExternalResults[index];
  if (!picked) return;

  if (!authSession) {
    pendingBookToImport = picked;
    pendingAdminAfterAuth = true;
    openAuthModal('login');
    showToast('Entre ou crie sua conta para adicionar este livro à sua estante.', '🔐');
    return;
  }

  switchMainView('admin');
  switchAdminTab('add');
  fillBookFormFromResult(picked);
};

function renderPublicProfilesDirectory() {
  const listEl = document.getElementById('public-profiles-list');
  const countEl = document.getElementById('public-profiles-count');
  if (!listEl) return;

  updatePlatformSearchControlsUI();

  const accounts = appState?.accounts || [];
  const comments = appState?.comments || [];
  const activeSlug = normalizeUsername(appState?.profile?.username);
  const ownSlug = authSession?.userId ? normalizeUsername(authSession.username) : '';
  const visibleAccounts = accounts.filter((acc) => {
    const slug = normalizeUsername(acc?.profile?.username);
    if (ownSlug && slug === ownSlug) return true;
    return isAccountPubliclyVisibleInDirectory(acc);
  });
  const followingList = getActiveFollowingList();
  const followingSet = new Set(followingList);
  const qNorm = normalizeSearchText(platformSearchTerm);

  const topCommunityCountEl = document.getElementById('top-community-count-badge');
  const topFollowingCountEl = document.getElementById('top-following-count-badge');
  const tabFollowingCountEl = document.getElementById('platform-following-tab-count');
  if (topCommunityCountEl) {
    topCommunityCountEl.textContent = `${visibleAccounts.length} ${visibleAccounts.length === 1 ? 'estante' : 'estantes'}`;
  }
  if (topFollowingCountEl) topFollowingCountEl.textContent = String(followingList.length);
  if (tabFollowingCountEl) tabFollowingCountEl.textContent = String(followingList.length);

  const scopeAccounts = platformSearchScope === 'following'
    ? visibleAccounts.filter((acc) => followingSet.has(normalizeUsername(acc.profile?.username)))
    : visibleAccounts;

  const filteredAccounts = qNorm
    ? scopeAccounts.filter((acc) => getAccountSearchableText(acc, comments).includes(qNorm))
    : scopeAccounts;

  if (countEl) {
    if (platformSearchScope === 'following') {
      countEl.textContent = `${filteredAccounts.length} seguido(s)`;
    } else {
      countEl.textContent = qNorm
        ? `${filteredAccounts.length} de ${visibleAccounts.length} ${visibleAccounts.length === 1 ? 'estante' : 'estantes'}`
        : `${visibleAccounts.length} ${visibleAccounts.length === 1 ? 'estante ativa' : 'estantes ativas'}`;
    }
  }

  const showUsersGrid = platformSearchScope === 'all' || platformSearchScope === 'users' || platformSearchScope === 'following';
  listEl.classList.toggle('hidden', !showUsersGrid);

function renderProfileCardHtml(acc, { activeSlug, ownSlug, followingSet }) {
  const p = acc.profile || {};
  const slug = normalizeUsername(p.username) || 'oseunome';
  const isVitrine = isEditorialVitrine(acc);
  const isActive = slug === activeSlug;
  const isOwnCard = Boolean(ownSlug && slug === ownSlug);
  const isFollowing = followingSet.has(slug);
  const followersCount = getFollowersListForUser(slug).length;
  const books = Array.isArray(acc.books) ? acc.books : [];
  const clubs = Array.isArray(acc.clubs) ? acc.clubs : [];
  const bookCount = books.length;
  const lifeCount = Array.isArray(p.lifeCatalog) ? p.lifeCatalog.length : 0;
  const currentReading = books.find((b) => b.shelf === 'reading');
  const avatarSrc = safeUrl(p.avatarUrl, '') || buildCreativeAvatarDataUri(p.name || slug, slug);

  const avatarHtml = `<img src="${escapeHtml(avatarSrc)}" alt="${escapeHtml(p.name || slug)}" onerror="handleAvatarError(this, '${escapeHtml(p.name || slug)}', '${escapeHtml(slug)}')" class="w-16 h-16 sm:w-20 sm:h-20 rounded-full object-cover ring-4 ring-paper-100 dark:ring-stone-700 shadow-md shrink-0 bg-stone-200 dark:bg-stone-700" />`;

  const visibleClubs = clubs.slice(0, 2);
  const extraClubs = clubs.length > 2 ? clubs.length - 2 : 0;
  const clubsBadgesHtml = visibleClubs.length > 0
    ? `<div class="flex flex-wrap items-center justify-center gap-1 w-full">
        ${visibleClubs.map((c) => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-paper-100 dark:bg-stone-800 border border-paper-200 dark:border-stone-700 text-[10px] font-medium text-stone-700 dark:text-stone-300 max-w-full truncate">
            <span>${escapeHtml(c.emoji || '📚')}</span>
            <span class="truncate">${escapeHtml(c.name)}</span>
          </span>
        `).join('')}
        ${extraClubs > 0 ? `<span class="text-[10px] font-semibold text-stone-400">+${extraClubs}</span>` : ''}
      </div>`
    : '';

  const readingBadgeHtml = currentReading
    ? `<div class="w-full px-2.5 py-1 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-800/50 text-[10px] font-semibold text-amber-900 dark:text-amber-200 truncate">
        📖 Lendo: ${escapeHtml(currentReading.title)}
      </div>`
    : '';

  const followCardBtnHtml = isOwnCard
    ? ''
    : `<button type="button" onclick="toggleFollowUser('${escapeHtml(slug)}', event)"
        class="shrink-0 px-2.5 py-1.5 rounded-xl text-[11px] font-bold transition border ${
          isFollowing
            ? 'bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
            : 'bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
        }" title="${isFollowing ? 'Deixar de seguir' : 'Seguir estante'}">
        ${isFollowing ? '✓ Seguindo' : '➕ Seguir'}
      </button>`;

  return `
    <div role="button" tabindex="0" onclick="selectPublicProfile('${escapeHtml(slug)}')"
      onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectPublicProfile('${escapeHtml(slug)}'); }"
      class="group cursor-pointer relative min-h-[320px] h-full rounded-2xl p-4 border flex flex-col items-center justify-between gap-2.5 text-center transition focus:outline-none focus:ring-2 focus:ring-amber-500 ${
        isActive
          ? 'bg-gradient-to-b from-amber-50 to-white dark:from-amber-950/40 dark:to-stone-900 border-amber-400 dark:border-amber-600 shadow-soft ring-2 ring-amber-400/40'
          : 'bg-paper-50 hover:bg-white dark:bg-stone-800/60 dark:hover:bg-stone-800 border-stone-200/80 dark:border-stone-700/80 hover:shadow-soft'
      }">
      <div class="w-full flex justify-between items-center gap-1 min-h-[1.25rem]">
        ${isVitrine
          ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-200 border border-amber-200/80 dark:border-amber-800/60">🏛️ Vitrine Editorial</span>'
          : (isDemoAccount(acc)
            ? '<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-stone-200/80 dark:bg-stone-700 text-stone-700 dark:text-stone-200">Exemplo</span>'
            : '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60">✨ Leitor Real</span>')}
        ${isActive
          ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-stone-950">✓ Estante Ativa</span>'
          : `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-stone-200/70 dark:bg-stone-700/70 text-stone-600 dark:text-stone-300 opacity-85 group-hover:opacity-100">${isVitrine ? 'Curadoria' : 'Perfil'}</span>`}
      </div>

      <div class="flex flex-col items-center gap-2 min-w-0 w-full">
        ${avatarHtml}
        <div class="min-w-0 w-full space-y-0.5">
          <h3 class="font-serif font-bold text-sm sm:text-base text-stone-900 dark:text-white line-clamp-1">${escapeHtml(p.name || slug)}</h3>
          <p class="text-xs font-semibold text-amber-700 dark:text-amber-400 truncate">@${escapeHtml(slug)}</p>
        </div>
        <p class="text-[11px] text-stone-500 dark:text-stone-400 line-clamp-2 leading-snug px-1">
          ${escapeHtml(p.bio || 'Estante literária aberta para recomendações e leituras.')}
        </p>
        ${clubsBadgesHtml}
        ${readingBadgeHtml}
      </div>

      <div class="w-full space-y-2 pt-1">
        <div class="flex flex-wrap items-center justify-center gap-1.5">
          <span class="inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-full bg-paper-100 dark:bg-stone-800 border border-paper-200 dark:border-stone-700 text-[10px] font-semibold text-stone-700 dark:text-stone-200">
            👥 ${followersCount} ${followersCount === 1 ? 'seg.' : 'segs.'}
          </span>
          <span class="inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-full bg-paper-100 dark:bg-stone-800 border border-paper-200 dark:border-stone-700 text-[10px] font-semibold text-stone-700 dark:text-stone-200">
            📚 ${bookCount} ${bookCount === 1 ? 'livro' : 'livros'}
          </span>
          ${lifeCount > 0
            ? `<span class="inline-flex items-center justify-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/50 text-[10px] font-semibold text-amber-800 dark:text-amber-200">🏛️ ${lifeCount} acervo</span>`
            : ''}
        </div>
        <div class="flex items-center gap-1.5 w-full">
          <span class="flex-1 py-1.5 rounded-xl text-xs font-bold transition ${
            isActive
              ? 'bg-stone-900 text-white dark:bg-amber-500 dark:text-stone-950'
              : 'bg-stone-100 group-hover:bg-amber-500 text-stone-700 group-hover:text-stone-950 dark:bg-stone-700 dark:text-stone-200 dark:group-hover:bg-amber-500 dark:group-hover:text-stone-950'
          }">
            ${isActive ? '✓ Em Destaque' : 'Ver Estante'}
          </span>
          ${followCardBtnHtml}
        </div>
      </div>
    </div>
  `;
}

  if (showUsersGrid) {
    const communityAccounts = sortCommunityAccounts(filteredAccounts.filter((acc) => !isEditorialVitrine(acc)));
    const editorialAccounts = filteredAccounts.filter((acc) => isEditorialVitrine(acc));
    const cardCtx = { activeSlug, ownSlug, followingSet };
    const communityCardsHtml = communityAccounts.map((acc) => renderProfileCardHtml(acc, cardCtx)).join('');
    const editorialCardsHtml = editorialAccounts.map((acc) => renderProfileCardHtml(acc, cardCtx)).join('');

    const emptyUsersHtml = filteredAccounts.length === 0
      ? (platformSearchScope === 'following' && !qNorm && followingList.length === 0
        ? `<div class="rounded-2xl p-6 border border-dashed border-stone-300 dark:border-stone-700 text-center space-y-2 bg-stone-50/70 dark:bg-stone-800/40">
            <p class="text-sm font-semibold text-stone-700 dark:text-stone-200">Você ainda não segue nenhuma estante.</p>
            <p class="text-xs text-stone-500 dark:text-stone-400">Clique em "➕ Seguir" nos perfis da comunidade para acompanhar as leituras por aqui.</p>
            <button type="button" onclick="setPlatformSearchScope('all')"
              class="mt-1 inline-flex items-center px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition">
              Explorar todos os perfis
            </button>
          </div>`
        : `<div class="rounded-2xl p-6 border border-dashed border-stone-300 dark:border-stone-700 text-center space-y-2 bg-stone-50/70 dark:bg-stone-800/40">
            <p class="text-sm font-semibold text-stone-700 dark:text-stone-200">Nenhuma pessoa encontrada para "${escapeHtml(platformSearchTerm.trim())}"</p>
            <p class="text-xs text-stone-500 dark:text-stone-400">Tente buscar outro nome, @usuario, livro ou assunto.</p>
            <button type="button" onclick="clearPlatformSearch()"
              class="mt-1 inline-flex items-center px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition">
              Limpar busca
            </button>
          </div>`)
      : '';

    const addProfileCardHtml = platformSearchScope === 'following'
      ? ''
      : `
        <button type="button" onclick="openAuthModal('signup')"
          class="group min-h-[320px] h-full rounded-2xl p-4 border-2 border-dashed border-stone-300 hover:border-amber-500 dark:border-stone-700 dark:hover:border-amber-500 bg-stone-50/50 hover:bg-amber-50/40 dark:bg-stone-900/40 dark:hover:bg-amber-950/20 flex flex-col items-center justify-center text-center gap-3 transition">
          <div class="w-14 h-14 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 flex items-center justify-center text-2xl shadow-xs group-hover:scale-105 transition">
            ➕
          </div>
          <div class="space-y-1">
            <p class="font-serif font-bold text-sm sm:text-base text-stone-800 dark:text-stone-100">Criar Meu Perfil</p>
            <p class="text-[11px] text-stone-500 dark:text-stone-400 leading-snug px-2">Cadastre sua estante e apareça aqui na vitrine</p>
          </div>
        </button>
      `;

    if (filteredAccounts.length === 0) {
      listEl.innerHTML = emptyUsersHtml;
    } else {
      const showCommunityBlock = communityAccounts.length > 0 || !qNorm;
      const communityBlockHtml = showCommunityBlock
        ? `
          <div id="community-profiles-block" class="space-y-3">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-xs sm:text-sm font-bold text-stone-800 dark:text-stone-100 flex items-center gap-1.5">
                <span>👥</span>
                <span>Estantes da Comunidade</span>
              </h3>
              <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/60">
                ${communityAccounts.length} ${communityAccounts.length === 1 ? 'leitor' : 'leitores'}
              </span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              ${communityCardsHtml}${addProfileCardHtml}
            </div>
          </div>
        `
        : '';

      const editorialBlockHtml = editorialAccounts.length > 0
        ? `
          <div id="editorial-vitrines-block" class="space-y-3 ${showCommunityBlock ? 'pt-5 border-t border-stone-100 dark:border-stone-800' : ''}">
            <div class="flex items-center justify-between gap-2">
              <h3 class="text-xs sm:text-sm font-bold text-stone-800 dark:text-stone-100 flex items-center gap-1.5">
                <span>🏛️</span>
                <span>Vitrines Editoriais Oficiais</span>
              </h3>
              <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/60">
                ${editorialAccounts.length} ${editorialAccounts.length === 1 ? 'curadoria' : 'curadorias'}
              </span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              ${editorialCardsHtml}
            </div>
          </div>
        `
        : '';

      listEl.innerHTML = communityBlockHtml + editorialBlockHtml;
    }
  }

  renderPlatformSearchResults(scopeAccounts, qNorm, filteredAccounts);
}

window.selectPublicProfile = function (username, options = {}) {
  const acc = findLocalAccountByUsername(username) || getOrCreatePresetShowcaseAccount(username);
  if (!acc) return;

  currentLifeGenre = 'all';
  lifeSearchTerm = '';
  lifeVisibleLimit = 60;
  const lifeInput = document.getElementById('life-search-input');
  if (lifeInput) lifeInput.value = '';

  loadAccountIntoWorkingState(acc);
  saveState();

  if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
    try {
      const nextUrl = isPrettyRoutesEnvironment()
        ? `${window.location.origin}/${encodeURIComponent(acc.profile.username)}`
        : (() => {
            const u = new URL(window.location.href);
            u.searchParams.set('u', acc.profile.username);
            return u.toString();
          })();
      window.history.replaceState(null, '', nextUrl);
    } catch (_) {}
  }

  renderAll();
  showToast(`Visualizando a estante de @${acc.profile.username}`, '📚');

  if (options.scroll !== false) {
    const heroCard = document.getElementById('active-profile-card') || document.getElementById('profile-name');
    if (heroCard) {
      heroCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      heroCard.classList.add('ring-4', 'ring-amber-400/70');
      if (profileHighlightTimeout) clearTimeout(profileHighlightTimeout);
      profileHighlightTimeout = setTimeout(() => {
        heroCard.classList.remove('ring-4', 'ring-amber-400/70');
      }, 1400);
    }
  }
};

function renderReadingClubSection() {
  const sec = document.getElementById('reading-club-section');
  if (!sec) return;

  const club = appState?.profile?.readingClub;
  if (!club || !club.enabled) {
    sec.classList.add('hidden');
    sec.innerHTML = '';
    return;
  }

  sec.classList.remove('hidden');
  const slug = getCleanUsername();
  const isFollowing = isFollowingUser(slug);
  const currentBook = (appState.books || []).find((b) => b.shelf === 'reading');

  const freeTier = club.freeTier || {};
  const paidTier = club.paidTier || {};
  const freePerksHtml = (freeTier.perks || []).map((perk) => `
    <li class="flex items-start gap-2 text-xs text-stone-600 dark:text-stone-300 leading-snug">
      <span class="text-emerald-600 dark:text-emerald-400 font-bold shrink-0">✓</span>
      <span>${escapeHtml(perk)}</span>
    </li>
  `).join('');
  const paidPerksHtml = (paidTier.perks || []).map((perk) => `
    <li class="flex items-start gap-2 text-xs text-stone-200 leading-snug">
      <span class="text-amber-400 font-bold shrink-0">✓</span>
      <span>${escapeHtml(perk)}</span>
    </li>
  `).join('');

  const freeCtaHtml = freeTier.ctaUrl
    ? `<a href="${escapeHtml(freeTier.ctaUrl)}" target="_blank" rel="noopener noreferrer nofollow ugc"
        class="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-white dark:text-stone-900 text-xs sm:text-sm font-bold transition">
        <span>${escapeHtml(freeTier.ctaLabel || 'Acompanhar Grátis')}</span>
        <span>→</span>
      </a>`
    : `<button type="button" onclick="toggleFollowUser('${escapeHtml(slug)}', event)"
        class="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition border ${
          isFollowing
            ? 'bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-700'
            : 'bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-white dark:text-stone-900 border-transparent'
        }">
        <span>${isFollowing ? '✓ Acompanhando Clube' : escapeHtml(freeTier.ctaLabel || 'Acompanhar Grátis')}</span>
      </button>`;

  const paidCtaHtml = paidTier.ctaUrl
    ? `<a href="${escapeHtml(paidTier.ctaUrl)}" target="_blank" rel="noopener noreferrer nofollow ugc"
        class="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-stone-950 text-xs sm:text-sm font-extrabold shadow-sm transition">
        <span>${escapeHtml(paidTier.ctaLabel || 'Quero ser Membro')}</span>
        <span>→</span>
      </a>`
    : `<button type="button" onclick="showToast('As inscrições pagas deste clube serão abertas em breve pelo curador.', '🤝')"
        class="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-500/90 hover:bg-amber-400 text-stone-950 text-xs sm:text-sm font-extrabold transition">
        <span>${escapeHtml(paidTier.ctaLabel || 'Quero ser Membro')} • Em breve</span>
      </button>`;

  const currentBookPillHtml = currentBook
    ? `<button type="button" onclick="openBookModal('${escapeHtml(currentBook.id)}')"
        class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 border border-amber-200 dark:border-amber-800 text-xs font-semibold text-amber-900 dark:text-amber-200 transition">
        <span>📖 Livro do Mês:</span>
        <span class="font-bold underline decoration-amber-400/70">${escapeHtml(currentBook.title)}</span>
      </button>`
    : '';

  sec.innerHTML = `
    <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
      <div class="space-y-1.5">
        <div class="flex flex-wrap items-center gap-2">
          <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 text-[11px] font-bold uppercase tracking-wider">
            <span>🤝</span>
            <span>Clube de Leitura</span>
          </span>
          ${club.nextMeeting ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-paper-100 dark:bg-stone-800 border border-paper-200 dark:border-stone-700 text-[11px] font-semibold text-stone-600 dark:text-stone-300">🗓️ ${escapeHtml(club.nextMeeting)}</span>` : ''}
        </div>
        <h2 class="font-serif text-xl sm:text-2xl font-bold text-stone-900 dark:text-white">${escapeHtml(club.name)}</h2>
        ${club.tagline ? `<p class="text-xs sm:text-sm text-stone-600 dark:text-stone-300 max-w-2xl">${escapeHtml(club.tagline)}</p>` : ''}
      </div>
      ${currentBookPillHtml ? `<div class="shrink-0">${currentBookPillHtml}</div>` : ''}
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <!-- Modalidade 1: Aberto (Grátis) -->
      <div class="rounded-2xl bg-paper-50 dark:bg-stone-800/60 border border-stone-200 dark:border-stone-700 p-5 flex flex-col justify-between gap-4">
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <p class="text-[11px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">Modalidade 1</p>
              <h3 class="font-serif text-lg font-bold text-stone-900 dark:text-white">${escapeHtml(freeTier.title || 'Aberto (Vitrine)')}</h3>
            </div>
            <span class="px-2.5 py-1 rounded-full bg-stone-200/80 dark:bg-stone-700 text-stone-800 dark:text-stone-100 text-xs font-extrabold">
              ${escapeHtml(freeTier.priceLabel || 'Grátis')}
            </span>
          </div>
          <ul class="space-y-2">${freePerksHtml}</ul>
        </div>
        <div>${freeCtaHtml}</div>
      </div>

      <!-- Modalidade 2: Membro do Clube (Pago) -->
      <div class="rounded-2xl bg-gradient-to-br from-stone-950 via-stone-900 to-stone-950 border border-amber-500/50 p-5 text-white shadow-soft flex flex-col justify-between gap-4">
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <p class="text-[11px] font-bold uppercase tracking-wider text-amber-300">Modalidade 2</p>
                ${club.badge ? `<span class="px-2 py-0.5 rounded-full bg-amber-500 text-stone-950 text-[10px] font-extrabold uppercase tracking-wider">${escapeHtml(club.badge)}</span>` : ''}
              </div>
              <h3 class="font-serif text-lg font-bold text-white mt-0.5">${escapeHtml(paidTier.title || 'Membro do Clube')}</h3>
            </div>
            <span class="px-3 py-1 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-300 text-xs sm:text-sm font-extrabold shrink-0">
              ${escapeHtml(paidTier.priceLabel || 'R$ 19,90/mês')}
            </span>
          </div>
          <ul class="space-y-2">${paidPerksHtml}</ul>
        </div>
        <div>${paidCtaHtml}</div>
      </div>
    </div>

    <p class="text-[11px] text-stone-500 dark:text-stone-400">
      💡 O livro não está incluso na mensalidade — cada participante compra ou lê no formato que preferir (físico ou Kindle).
    </p>
  `;
}

function renderDigitalReadingHubLinks() {
  const kuEl = document.getElementById('hub-link-kindle-unlimited');
  const audibleEl = document.getElementById('hub-link-audible');
  const devicesEl = document.getElementById('hub-link-kindle-devices');
  const bfBooksEl = document.getElementById('bf-link-books');
  const bfKindleEl = document.getElementById('bf-link-kindle');
  const bfMainEl = document.getElementById('bf-link-main');
  if (kuEl) kuEl.href = buildAmazonKindleUnlimitedUrl();
  if (audibleEl) audibleEl.href = buildAmazonAudibleHomeUrl();
  if (devicesEl) devicesEl.href = buildAmazonKindleDevicesUrl();
  if (bfBooksEl) bfBooksEl.href = buildAmazonBlackFridayBooksUrl();
  if (bfKindleEl) bfKindleEl.href = buildAmazonBlackFridayKindleUrl();
  if (bfMainEl) bfMainEl.href = buildAmazonBlackFridayMainUrl();
}

function renderPublicShelf() {
  if (!document.getElementById('reading-books-container')) {
    renderDigitalReadingHubLinks();
    updateStructuredDataJsonLd();
    return;
  }

  syncPublicDirectoryPlacement();
  renderPublicProfilesDirectory();
  renderPublicProfile();
  renderReadingClubSection();
  renderDigitalReadingHubLinks();

  const allBooks = appState.books || [];
  const lifeCatalog = Array.isArray(appState.profile?.lifeCatalog) ? appState.profile.lifeCatalog : [];
  if (currentShelfFilter === 'life' && lifeCatalog.length === 0) {
    currentShelfFilter = 'all';
  }

  const counts = {
    all: allBooks.length,
    reading: allBooks.filter((b) => b.shelf === 'reading').length,
    read: allBooks.filter((b) => b.shelf === 'read').length,
    wishlist: allBooks.filter((b) => b.shelf === 'wishlist').length,
    life: lifeCatalog.length
  };

  document.getElementById('count-all').textContent = counts.all;
  document.getElementById('count-reading').textContent = counts.reading;
  document.getElementById('count-read').textContent = counts.read;
  document.getElementById('count-wishlist').textContent = counts.wishlist;
  const tabLife = document.getElementById('tab-shelf-life');
  const countLifeEl = document.getElementById('count-life');
  if (countLifeEl) countLifeEl.textContent = String(counts.life);

  // Estilo ativo nas abas de filtro
  document.querySelectorAll('.shelf-tab').forEach((btn) => {
    const active = btn.dataset.filter === currentShelfFilter;
    btn.className = active
      ? 'shelf-tab shrink-0 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition bg-stone-900 text-white dark:bg-amber-500 dark:text-stone-950 shadow-sm'
      : 'shelf-tab shrink-0 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition bg-stone-100/80 dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700';
  });
  if (tabLife) tabLife.classList.toggle('hidden', counts.life === 0);

  const qNorm = normalizeSearchText(publicSearchTerm);
  const filteredBooks = allBooks.filter((b) => {
    if (!qNorm) return true;
    return getBookSearchableText(b).includes(qNorm);
  });

  const readingBooks = filteredBooks.filter((b) => b.shelf === 'reading');
  const readBooks = filteredBooks.filter((b) => b.shelf === 'read');
  const wishlistBooks = filteredBooks.filter((b) => b.shelf === 'wishlist');

  const showReading = currentShelfFilter === 'all' || currentShelfFilter === 'reading';
  const showRead = currentShelfFilter === 'all' || currentShelfFilter === 'read';
  const showWishlist = currentShelfFilter === 'all' || currentShelfFilter === 'wishlist';

  const secReading = document.getElementById('section-reading');
  const secRead = document.getElementById('section-read');
  const secWishlist = document.getElementById('section-wishlist');
  const emptySearchEl = document.getElementById('public-empty-search');

  const readingVisible = showReading && (readingBooks.length > 0 || (currentShelfFilter === 'reading' && !qNorm));
  const readVisible = showRead && (readBooks.length > 0 || (currentShelfFilter === 'read' && !qNorm));
  const wishlistVisible = showWishlist && (wishlistBooks.length > 0 || (currentShelfFilter === 'wishlist' && !qNorm));

  secReading.classList.toggle('hidden', !readingVisible);
  secRead.classList.toggle('hidden', !readVisible);
  secWishlist.classList.toggle('hidden', !wishlistVisible);

  renderReadingCards(readingBooks);
  renderGridCards('read-books-container', readBooks, 'read');
  renderGridCards('wishlist-books-container', wishlistBooks, 'wishlist');
  renderLifeCatalogSummary(lifeCatalog, qNorm);
  const lifeVisible = renderLifeCatalogSection(lifeCatalog, qNorm);

  const nothingVisible = !readingVisible && !readVisible && !wishlistVisible && !lifeVisible;
  emptySearchEl.classList.toggle('hidden', !nothingVisible);
  refreshIcons();
}

function getLifeCatalogSearchableText(item) {
  return normalizeSearchText([
    item.title,
    item.author,
    item.genre,
    item.subgenre,
    item.year
  ].join(' '));
}

function getLifeGenreStats(lifeCatalog = []) {
  const counts = new Map();
  for (const item of lifeCatalog) {
    const g = String(item.genre || 'Geral').trim() || 'Geral';
    counts.set(g, (counts.get(g) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

function renderLifeCatalogSummary(lifeCatalog = [], qNorm = '') {
  const card = document.getElementById('life-catalog-summary-card');
  if (!card) return;
  const shouldShow = currentShelfFilter === 'all' && !qNorm && lifeCatalog.length > 0;
  card.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) return;

  const genres = getLifeGenreStats(lifeCatalog);
  const countEl = document.getElementById('life-summary-count');
  const subEl = document.getElementById('life-summary-subtitle');
  const genresEl = document.getElementById('life-summary-genres');
  if (countEl) countEl.textContent = String(lifeCatalog.length);
  if (subEl) {
    subEl.textContent = `${lifeCatalog.length} obras catalogadas em ${genres.length} ${genres.length === 1 ? 'gênero literário' : 'gêneros literários'}.`;
  }
  if (genresEl) {
    genresEl.innerHTML = genres.map(([genre, total]) => `
      <button type="button" onclick="openLifeCatalogGenre('${escapeHtml(genre)}')"
        class="px-3 py-1.5 rounded-full text-xs font-semibold bg-white hover:bg-amber-100 dark:bg-stone-800 dark:hover:bg-stone-700 border border-amber-200/80 dark:border-stone-700 text-stone-700 dark:text-stone-200 transition shadow-2xs">
        ${escapeHtml(genre)} <span class="text-amber-700 dark:text-amber-400 font-bold">(${total})</span>
      </button>
    `).join('');
  }
}

window.openLifeCatalogGenre = function (genre) {
  currentLifeGenre = String(genre || 'all');
  lifeVisibleLimit = 60;
  setShelfFilter('life');
};

window.setLifeGenre = function (genre) {
  currentLifeGenre = String(genre || 'all');
  lifeVisibleLimit = 60;
  renderPublicShelf();
};

window.handleLifeCatalogSearch = function (term) {
  lifeSearchTerm = String(term || '');
  lifeVisibleLimit = 60;
  const clearBtn = document.getElementById('btn-clear-life-search');
  if (clearBtn) {
    clearBtn.classList.toggle('hidden', lifeSearchTerm.trim().length === 0);
  }
  renderPublicShelf();
};

window.clearLifeCatalogSearch = function () {
  const input = document.getElementById('life-search-input');
  if (input) input.value = '';
  handleLifeCatalogSearch('');
};

window.showMoreLifeCatalog = function () {
  lifeVisibleLimit += 60;
  renderPublicShelf();
};

window.showAllLifeCatalog = function () {
  lifeVisibleLimit = 5000;
  renderPublicShelf();
};

window.handleLifeCoverError = function (img) {
  if (!img || img.dataset.fallbackApplied === '1') return;
  img.dataset.fallbackApplied = '1';
  img.src = buildFallbackCoverDataUri(img.dataset.coverTitle || '', img.dataset.coverAuthor || '');
};

function renderLifeCatalogSection(lifeCatalog = [], publicQNorm = '') {
  const sec = document.getElementById('section-life-catalog');
  const chipsEl = document.getElementById('life-genre-chips');
  const container = document.getElementById('life-catalog-container');
  const paginationEl = document.getElementById('life-catalog-pagination');
  const subtitleEl = document.getElementById('life-catalog-subtitle');
  if (!sec || !container) return false;

  if (lifeCatalog.length === 0) {
    sec.classList.add('hidden');
    return false;
  }

  const effectiveQNorm = currentShelfFilter === 'life'
    ? normalizeSearchText(lifeSearchTerm || publicSearchTerm)
    : publicQNorm;

  const isGlobalSearchMatch = currentShelfFilter === 'all' && Boolean(publicQNorm);
  if (currentShelfFilter !== 'life' && !isGlobalSearchMatch) {
    sec.classList.add('hidden');
    return false;
  }

  const genres = getLifeGenreStats(lifeCatalog);
  if (currentLifeGenre !== 'all' && !genres.some(([g]) => g === currentLifeGenre)) {
    currentLifeGenre = 'all';
  }

  const filtered = lifeCatalog.filter((item) => {
    if (currentShelfFilter === 'life' && currentLifeGenre !== 'all' && item.genre !== currentLifeGenre) {
      return false;
    }
    if (!effectiveQNorm) return true;
    return getLifeCatalogSearchableText(item).includes(effectiveQNorm);
  });

  if (isGlobalSearchMatch && filtered.length === 0) {
    sec.classList.add('hidden');
    return false;
  }

  sec.classList.remove('hidden');

  if (chipsEl) {
    const showChips = currentShelfFilter === 'life';
    chipsEl.classList.toggle('hidden', !showChips);
    if (showChips) {
      const allBtn = `
        <button type="button" onclick="setLifeGenre('all')"
          class="shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold transition ${
            currentLifeGenre === 'all'
              ? 'bg-stone-900 text-white dark:bg-amber-500 dark:text-stone-950 shadow-sm'
              : 'bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800'
          }">
          Todos (${lifeCatalog.length})
        </button>
      `;
      const genreBtns = genres.map(([genre, total]) => `
        <button type="button" onclick="setLifeGenre('${escapeHtml(genre)}')"
          class="shrink-0 px-3 py-1.5 rounded-full text-xs font-semibold transition ${
            currentLifeGenre === genre
              ? 'bg-stone-900 text-white dark:bg-amber-500 dark:text-stone-950 shadow-sm'
              : 'bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-stone-100 dark:hover:bg-stone-800'
          }">
          ${escapeHtml(genre)} (${total})
        </button>
      `).join('');
      chipsEl.innerHTML = allBtn + genreBtns;
    }
  }

  if (subtitleEl) {
    subtitleEl.textContent = filtered.length === lifeCatalog.length
      ? `${lifeCatalog.length} obras organizadas por gênero literário com compra direta na Amazon.`
      : `Exibindo ${filtered.length} de ${lifeCatalog.length} obras no Acervo da Vida.`;
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="col-span-full bg-white dark:bg-stone-900 rounded-3xl border border-dashed border-stone-300 dark:border-stone-700 p-8 text-center text-sm text-stone-500">
        Nenhuma obra encontrada neste filtro do Acervo da Vida.
      </div>`;
    if (paginationEl) paginationEl.classList.add('hidden');
    return true;
  }

  const visibleSlice = filtered.slice(0, lifeVisibleLimit);
  container.innerHTML = visibleSlice.map((item) => {
    const amazonHref = buildAmazonUrl({ title: item.title, author: item.author });
    const kindleHref = buildAmazonKindleBookUrl({ title: item.title, author: item.author });
    const coverSrc = item.coverUrl || buildFallbackCoverDataUri(item.title, item.author);
    return `
      <article class="bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 rounded-2xl p-4 shadow-2xs flex flex-col justify-between gap-3">
        <div class="flex gap-3.5 items-start min-w-0">
          <div class="w-16 sm:w-[72px] shrink-0 aspect-[2/3] rounded-xl overflow-hidden bg-stone-100 dark:bg-stone-800 shadow-book book-spine-effect">
            <img src="${escapeHtml(coverSrc)}" alt="Capa de ${escapeHtml(item.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"
              data-cover-title="${escapeHtml(item.title)}" data-cover-author="${escapeHtml(item.author)}"
              onerror="handleLifeCoverError(this)" class="w-full h-full object-cover" />
          </div>
          <div class="space-y-1.5 min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100/80 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                ${escapeHtml(item.genre)}
              </span>
              ${item.year ? `<span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-stone-100 dark:bg-stone-800 text-stone-500 dark:text-stone-400">${escapeHtml(item.year)}</span>` : ''}
            </div>
            <h3 class="font-serif font-bold text-base text-stone-900 dark:text-white leading-snug">
              ${escapeHtml(item.title)}
            </h3>
            <p class="text-xs text-stone-500 dark:text-stone-400">
              ${escapeHtml(item.author)}${item.subgenre ? ` • ${escapeHtml(item.subgenre)}` : ''}
            </p>
          </div>
        </div>

        <div class="pt-2 border-t border-stone-100 dark:border-stone-800 flex items-center gap-2">
          <a href="${escapeHtml(amazonHref)}" target="_blank" rel="noopener noreferrer"
            class="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-stone-950 font-bold text-xs shadow-2xs transition">
            <span>🛒 Comprar na Amazon</span>
          </a>
          <a href="${escapeHtml(kindleHref)}" target="_blank" rel="noopener noreferrer"
            class="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-200 text-xs font-semibold transition"
            title="Buscar versão Kindle na Amazon">
            <span>📱 Kindle</span>
          </a>
        </div>
      </article>
    `;
  }).join('');

  if (paginationEl) {
    const remaining = filtered.length - visibleSlice.length;
    if (remaining > 0) {
      paginationEl.classList.remove('hidden');
      paginationEl.innerHTML = `
        <button type="button" onclick="showMoreLifeCatalog()"
          class="px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-stone-950 text-xs sm:text-sm font-bold shadow-sm transition">
          Carregar mais (${Math.min(60, remaining)} de ${remaining} restantes)
        </button>
        <button type="button" onclick="showAllLifeCatalog()"
          class="px-4 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 text-xs sm:text-sm font-semibold transition">
          Mostrar todas (${filtered.length})
        </button>
      `;
    } else {
      paginationEl.classList.add('hidden');
      paginationEl.innerHTML = '';
    }
  }

  return true;
}

function renderReadingCards(books) {
  const container = document.getElementById('reading-books-container');
  if (books.length === 0) {
    container.innerHTML = `
      <div class="bg-white dark:bg-stone-900 rounded-3xl border border-dashed border-stone-300 dark:border-stone-700 p-8 text-center text-sm text-stone-500">
        Nenhum livro em "Lendo Agora" no momento. Adicione ou mova um livro pelo Painel Admin.
      </div>`;
    return;
  }

  container.innerHTML = books.map((book) => {
    const coverSrc = safeUrl(book.coverUrl, '') || buildFallbackCoverDataUri(book.title, book.author);
    const amazonHref = buildAmazonUrl(book);
    const commentsCount = getCommentsCountForBook(book.id);
    const progress = Math.max(0, Math.min(100, Number(book.progress) || 0));

    return `
      <article class="relative overflow-hidden bg-gradient-to-br from-white via-paper-50 to-amber-50/50 dark:from-stone-900 dark:via-stone-900 dark:to-amber-950/20 border border-amber-200/70 dark:border-stone-800 rounded-3xl p-5 sm:p-7 shadow-soft">
        <div class="flex flex-col sm:flex-row gap-6 items-center sm:items-stretch">
          <!-- Capa em destaque -->
          <button type="button" onclick="openBookModal('${escapeHtml(book.id)}')"
            class="group relative w-36 sm:w-44 aspect-[2/3] rounded-2xl overflow-hidden shadow-book book-spine-effect shrink-0 bg-stone-200 dark:bg-stone-800 focus:outline-none focus:ring-2 focus:ring-amber-500">
            <img src="${escapeHtml(coverSrc)}" alt="Capa de ${escapeHtml(book.title)}"
              ${renderBookCoverImgAttrs(book)}
              class="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
          </button>

          <!-- Informações do Livro Atual -->
          <div class="flex-1 flex flex-col justify-between space-y-4 text-center sm:text-left min-w-0">
            <div class="space-y-2.5">
              <div class="flex flex-wrap items-center justify-center sm:justify-start gap-2">
                <span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300">
                  <span class="w-2 h-2 rounded-full bg-amber-500 animate-pulse"></span>
                  Leitura em Andamento
                </span>
                ${book.superIndico ? '<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-gradient-to-r from-amber-400 to-yellow-300 text-stone-950 shadow-xs">🏆 Super Indico</span>' : ''}
                ${renderBookTagBadge(book)}
                <span class="text-xs font-semibold text-stone-500 dark:text-stone-400">${progress}% concluído</span>
              </div>

              <div>
                <h3 onclick="openBookModal('${escapeHtml(book.id)}')"
                  class="cursor-pointer font-serif text-2xl sm:text-3xl font-bold text-stone-900 dark:text-white hover:text-terracotta-600 dark:hover:text-amber-400 transition leading-tight">
                  ${escapeHtml(book.title)}
                </h3>
                <p class="text-sm sm:text-base font-medium text-stone-500 dark:text-stone-400 mt-1">${escapeHtml(book.author)}</p>
              </div>

              <!-- Barra de Progresso -->
              <div class="w-full max-w-md mx-auto sm:mx-0">
                <div class="h-2.5 w-full rounded-full bg-stone-200/80 dark:bg-stone-800 overflow-hidden">
                  <div class="h-full rounded-full bg-gradient-to-r from-amber-500 to-terracotta-500 transition-all duration-500" style="width: ${progress}%"></div>
                </div>
              </div>

              <p class="text-sm text-stone-600 dark:text-stone-300 leading-relaxed line-clamp-3">
                ${escapeHtml(book.synopsis || book.review || 'Clique para ver os detalhes desta obra e participar da discussão.')}
              </p>
            </div>

            <!-- Botões de Ação -->
            <div class="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pt-1">
              <a href="${escapeHtml(amazonHref)}" target="_blank" rel="noopener noreferrer"
                class="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-stone-950 font-bold text-sm shadow-sm transition">
                <i data-lucide="shopping-bag" class="w-4 h-4"></i>
                <span>Comprar na Amazon</span>
                <i data-lucide="external-link" class="w-3.5 h-3.5 opacity-75"></i>
              </a>

              <button type="button" onclick="openBookModal('${escapeHtml(book.id)}')"
                class="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white dark:bg-stone-800 hover:bg-stone-100 dark:hover:bg-stone-700 border border-stone-200 dark:border-stone-700 text-stone-800 dark:text-stone-100 text-sm font-semibold transition">
                <i data-lucide="message-circle" class="w-4 h-4 text-amber-600"></i>
                <span>Comentários (${commentsCount})</span>
              </button>
            </div>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

function renderGridCards(containerId, books, shelfType) {
  const container = document.getElementById(containerId);
  if (books.length === 0) {
    container.innerHTML = `
      <div class="col-span-full bg-white dark:bg-stone-900 rounded-3xl border border-dashed border-stone-300 dark:border-stone-700 p-8 text-center text-sm text-stone-500">
        Nenhum livro nesta prateleira ainda.
      </div>`;
    return;
  }

  container.innerHTML = books.map((book) => {
    const coverSrc = safeUrl(book.coverUrl, '') || buildFallbackCoverDataUri(book.title, book.author);
    const amazonHref = buildAmazonUrl(book);
    const commentsCount = getCommentsCountForBook(book.id);
    const snippet = shelfType === 'read'
      ? (book.review || book.synopsis || '')
      : (book.synopsis || book.review || '');

    return `
      <article class="group bg-white dark:bg-stone-900 border border-stone-200/80 dark:border-stone-800 rounded-3xl p-4 sm:p-5 shadow-sm hover:shadow-soft transition flex flex-col justify-between gap-4">
        <div class="space-y-4">
          <!-- Topo com Capa + Título + Nota -->
          <div class="flex gap-4">
            <button type="button" onclick="openBookModal('${escapeHtml(book.id)}')"
              class="w-24 aspect-[2/3] rounded-xl overflow-hidden shadow-book book-spine-effect shrink-0 bg-stone-200 dark:bg-stone-800 focus:outline-none focus:ring-2 focus:ring-amber-500">
              <img src="${escapeHtml(coverSrc)}" alt="Capa de ${escapeHtml(book.title)}"
                ${renderBookCoverImgAttrs(book)}
                class="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
            </button>

            <div class="flex-1 min-w-0 flex flex-col justify-between py-0.5">
              <div>
                <h3 onclick="openBookModal('${escapeHtml(book.id)}')"
                  class="cursor-pointer font-serif font-bold text-lg text-stone-900 dark:text-white group-hover:text-terracotta-600 dark:group-hover:text-amber-400 transition leading-snug line-clamp-2">
                  ${escapeHtml(book.title)}
                </h3>
                <p class="text-xs sm:text-sm text-stone-500 dark:text-stone-400 mt-1 truncate">${escapeHtml(book.author)}</p>
              </div>

              <div class="pt-2 flex flex-wrap items-center gap-1.5">
                ${book.superIndico ? '<span class="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-gradient-to-r from-amber-400 to-yellow-300 text-stone-950 shadow-2xs">🏆 Super Indico</span>' : ''}
                ${renderBookTagBadge(book, true)}
                ${shelfType === 'read' && Number(book.rating) > 0
                  ? renderStars(book.rating, 'w-4 h-4')
                  : (shelfType === 'wishlist'
                    ? '<span class="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300">Na lista de desejos</span>'
                    : '')}
              </div>
            </div>
          </div>

          <!-- Resenha ou Sinopse curta -->
          ${snippet ? `
            <p class="text-xs sm:text-sm text-stone-600 dark:text-stone-300 leading-relaxed line-clamp-3">
              ${escapeHtml(snippet)}
            </p>
          ` : ''}
        </div>

        <!-- Rodapé do Card -->
        <div class="pt-3 border-t border-stone-100 dark:border-stone-800 flex items-center justify-between gap-2">
          <a href="${escapeHtml(amazonHref)}" target="_blank" rel="noopener noreferrer"
            class="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-stone-950 font-bold text-xs shadow-2xs transition">
            <i data-lucide="shopping-bag" class="w-3.5 h-3.5"></i>
            <span>Amazon</span>
          </a>

          <button type="button" onclick="openBookModal('${escapeHtml(book.id)}')"
            class="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-200 text-xs font-semibold transition"
            title="Ver detalhes e comentários">
            <i data-lucide="message-circle" class="w-3.5 h-3.5 text-amber-600"></i>
            <span>${commentsCount}</span>
          </button>
        </div>
      </article>
    `;
  }).join('');
}

/* ==========================================================================
   MODAL DE LIVRO & COMENTÁRIOS COM LOGIN ULTRARRÁPIDO
   ========================================================================== */
function getVisitor() {
  try {
    const raw = localStorage.getItem(VISITOR_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function setVisitor(visitor) {
  if (visitor) {
    localStorage.setItem(VISITOR_KEY, JSON.stringify(visitor));
  } else {
    localStorage.removeItem(VISITOR_KEY);
  }
}

window.openBookModal = function (bookId) {
  const book = (appState.books || []).find((b) => b.id === bookId);
  if (!book) return;
  activeModalBookId = bookId;

  const modal = document.getElementById('book-modal');
  const shelfMeta = getShelfMeta(book.shelf);
  const badgeEl = document.getElementById('modal-book-shelf-badge');
  badgeEl.textContent = shelfMeta.label;
  badgeEl.className = `inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${shelfMeta.badgeClass}`;

  const coverEl = document.getElementById('modal-book-cover');
  coverEl.dataset.fallbackApplied = '';
  coverEl.dataset.healingApplied = '';
  coverEl.dataset.bookId = book.id || '';
  coverEl.dataset.bookTitle = book.title || '';
  coverEl.dataset.bookAuthor = book.author || '';
  coverEl.dataset.bookIsbn = book.isbn || '';
  coverEl.onload = function () {
    handleBookCoverLoad(this);
  };
  coverEl.onerror = function () {
    handleBookCoverError(this);
  };
  coverEl.src = safeUrl(book.coverUrl, '') || buildFallbackCoverDataUri(book.title, book.author);
  coverEl.alt = `Capa de ${book.title}`;

  document.getElementById('modal-book-title').textContent = book.title;
  document.getElementById('modal-book-author').textContent = book.author;

  // Meta (Super Indico, Estrelas ou Progresso)
  const metaEl = document.getElementById('modal-book-meta');
  const metaItems = [];
  if (book.superIndico) {
    metaItems.push('<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-gradient-to-r from-amber-400 to-yellow-300 text-stone-950 text-xs font-bold shadow-2xs">🏆 Super Indico</span>');
  }
  const tagBadge = renderBookTagBadge(book);
  if (tagBadge) {
    metaItems.push(tagBadge);
  }
  if (Number(book.rating) > 0) {
    metaItems.push(`<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/50 text-xs font-semibold">${renderStars(book.rating, 'w-3.5 h-3.5')} (${book.rating}/5)</span>`);
  }
  if (book.shelf === 'reading') {
    metaItems.push(`<span class="inline-flex items-center px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 text-xs font-semibold">Progresso: ${Number(book.progress) || 0}%</span>`);
  }
  if (book.isbn) {
    metaItems.push(`<span class="inline-flex items-center px-2.5 py-1 rounded-lg bg-stone-100 dark:bg-stone-800 text-[11px] font-mono text-stone-500">ISBN: ${escapeHtml(book.isbn)}</span>`);
  }
  metaEl.innerHTML = metaItems.join('');

  document.getElementById('modal-book-amazon-btn').href = buildAmazonUrl(book);
  const modalKindleEl = document.getElementById('modal-book-kindle-btn');
  const modalAudibleEl = document.getElementById('modal-book-audible-btn');
  if (modalKindleEl) modalKindleEl.href = buildAmazonKindleBookUrl(book);
  if (modalAudibleEl) modalAudibleEl.href = buildAmazonAudibleBookUrl(book);
  updateModalCopyBookButton(book);

  const reviewBox = document.getElementById('modal-book-review-box');
  const reviewEl = document.getElementById('modal-book-review');
  if (book.review && book.review.trim()) {
    reviewEl.textContent = book.review;
    reviewBox.classList.remove('hidden');
  } else {
    reviewBox.classList.add('hidden');
  }

  const synopsisEl = document.getElementById('modal-book-synopsis');
  synopsisEl.textContent = book.synopsis && book.synopsis.trim()
    ? book.synopsis
    : 'Nenhuma sinopse cadastrada para esta obra ainda.';

  renderModalVisitorArea();
  renderModalComments(bookId);

  modal.classList.remove('hidden');
  modal.classList.add('flex');
  document.body.classList.add('overflow-hidden');
  refreshIcons();
};

window.closeBookModal = function () {
  const modal = document.getElementById('book-modal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  document.body.classList.remove('overflow-hidden');
  activeModalBookId = null;
};

function isCurrentUserActiveShelfOwner() {
  return Boolean(authSession?.userId && normalizeUsername(authSession.username) === getCleanUsername());
}

function getAuthenticatedCommentAuthor() {
  if (!authSession?.userId) return null;
  const acc = findLocalAccountById(authSession.userId);
  const slug = normalizeUsername(acc?.profile?.username || authSession.username);
  const name = String(acc?.profile?.name || slug || 'Leitor(a)').trim() || 'Leitor(a)';
  const handle = slug ? `@${slug}` : '';
  return { userId: authSession.userId, name, handle };
}

function renderModalVisitorArea() {
  const authAuthor = getAuthenticatedCommentAuthor();
  const authBox = document.getElementById('visitor-auth-required-box');
  const commentForm = document.getElementById('visitor-comment-form');
  const disabledBox = document.getElementById('visitor-comments-disabled-box');
  if (!authBox || !commentForm) return;

  const commentsPaused = Boolean(appState?.profile?.commentsDisabled) && !isCurrentUserActiveShelfOwner();
  if (commentsPaused) {
    authBox.classList.add('hidden');
    commentForm.classList.add('hidden');
    if (disabledBox) disabledBox.classList.remove('hidden');
    return;
  }

  if (disabledBox) disabledBox.classList.add('hidden');
  if (authAuthor && authAuthor.name) {
    authBox.classList.add('hidden');
    commentForm.classList.remove('hidden');
    const handleText = authAuthor.handle ? ` (${authAuthor.handle})` : '';
    document.getElementById('visitor-current-label').textContent = `${authAuthor.name}${handleText}`;
  } else {
    commentForm.classList.add('hidden');
    authBox.classList.remove('hidden');
  }
}

window.handleVisitorLogin = function (event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  openAuthModal('login');
  showToast('Entre com sua conta (Google ou e-mail) para comentar.', '🔐');
};

window.logoutVisitor = function () {
  if (typeof handleAuthLogout === 'function') {
    void handleAuthLogout();
  }
};

function findDuplicateBookInAccount(booksList = [], srcBook = {}) {
  const targetIsbn = cleanIsbn(srcBook.isbn);
  const targetTitle = normalizeSearchText(srcBook.title);
  const targetAuthor = normalizeSearchText(srcBook.author);
  return (Array.isArray(booksList) ? booksList : []).find((b) => {
    if (targetIsbn && cleanIsbn(b.isbn) === targetIsbn) return true;
    return targetTitle && normalizeSearchText(b.title) === targetTitle && normalizeSearchText(b.author) === targetAuthor;
  }) || null;
}

function updateModalCopyBookButton(book) {
  const copyBtn = document.getElementById('modal-book-copy-btn');
  if (!copyBtn || !book) return;

  const viewedSlug = getCleanUsername();
  const isOwnShelf = Boolean(authSession?.userId && normalizeUsername(authSession.username) === viewedSlug);
  if (isOwnShelf) {
    copyBtn.classList.add('hidden');
    return;
  }

  const ownAcc = authSession?.userId ? findLocalAccountById(authSession.userId) : null;
  const alreadyHas = ownAcc ? Boolean(findDuplicateBookInAccount(ownAcc.books, book)) : false;

  copyBtn.classList.remove('hidden');
  copyBtn.disabled = alreadyHas;
  if (alreadyHas) {
    copyBtn.className = 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 font-semibold text-sm w-full sm:w-auto cursor-default';
    copyBtn.innerHTML = '<span>✓</span><span>Já está na sua estante</span>';
  } else {
    copyBtn.className = 'inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-stone-100 hover:bg-amber-100 dark:bg-stone-800 dark:hover:bg-amber-950/60 text-stone-800 dark:text-stone-100 border border-stone-200 dark:border-stone-700 font-semibold text-sm transition w-full sm:w-auto';
    copyBtn.innerHTML = '<span>➕</span><span>Quero Ler na Minha Estante</span>';
  }
}

async function addBookToOwnWishlist(srcBook) {
  if (!authSession?.userId || !srcBook) return null;
  const ownAcc = findLocalAccountById(authSession.userId);
  if (!ownAcc) return null;

  const existing = findDuplicateBookInAccount(ownAcc.books, srcBook);
  if (existing) {
    return { book: existing, created: false };
  }

  const copiedBook = sanitizeBook({
    id: generateId('book'),
    title: srcBook.title,
    author: srcBook.author,
    coverUrl: srcBook.coverUrl || srcBook.thumbnail || '',
    shelf: 'wishlist',
    rating: 0,
    progress: 0,
    synopsis: srcBook.synopsis || srcBook.description || '',
    review: '',
    isbn: srcBook.isbn || '',
    bookTag: srcBook.bookTag || '',
    createdAt: new Date().toISOString()
  });

  if (!Array.isArray(ownAcc.books)) ownAcc.books = [];
  ownAcc.books.unshift(copiedBook);

  if (normalizeUsername(appState.profile?.username) === normalizeUsername(ownAcc.profile?.username)) {
    appState.books.unshift(copiedBook);
  }
  saveState();
  await syncBookInBackground(copiedBook, ownAcc.userId);
  return { book: copiedBook, created: true };
}

async function applyPendingBookCopyAfterAuth() {
  if (!pendingBookToImport || !pendingBookToImport.directCopyWishlist || !authSession?.userId) {
    return false;
  }
  const srcBook = pendingBookToImport;
  pendingBookToImport = null;
  const result = await addBookToOwnWishlist(srcBook);
  if (result?.created) {
    showToast(`"${result.book.title}" salvo em Quero Ler na sua estante! 🎯`, '✅');
  } else if (result?.book) {
    showToast(`"${result.book.title}" já estava na sua estante.`, 'ℹ️');
  }
  return true;
}

window.copyModalBookToMyShelf = async function () {
  const book = (appState.books || []).find((b) => b.id === activeModalBookId);
  if (!book) return;

  if (!authSession?.userId) {
    pendingBookToImport = {
      title: book.title,
      author: book.author,
      coverUrl: book.coverUrl || '',
      synopsis: book.synopsis || '',
      isbn: book.isbn || '',
      directCopyWishlist: true
    };
    pendingAdminAfterAuth = false;
    closeBookModal();
    openAuthModal('login');
    showToast('Entre ou crie sua conta para salvar este livro em "Quero Ler".', '🔐');
    return;
  }

  const result = await addBookToOwnWishlist(book);
  if (result) {
    updateModalCopyBookButton(book);
    renderPublicProfilesDirectory();
    if (result.created) {
      showToast(`"${book.title}" adicionado à sua lista Quero Ler! 🎯`, '✅');
    } else {
      showToast(`"${book.title}" já está na sua estante!`, 'ℹ️');
    }
  }
};

function getVisitorOwnedCommentIds() {
  try {
    const raw = localStorage.getItem(VISITOR_COMMENTS_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function addVisitorOwnedCommentId(commentId) {
  if (!commentId) return;
  try {
    const list = getVisitorOwnedCommentIds();
    if (!list.includes(commentId)) {
      list.push(commentId);
      localStorage.setItem(VISITOR_COMMENTS_KEY, JSON.stringify(list.slice(-100)));
    }
  } catch (_) {}
}

function canDeleteComment(comment) {
  if (!comment || !comment.id) return false;
  const isShelfOwner = Boolean(authSession?.userId && normalizeUsername(authSession.username) === getCleanUsername());
  if (isShelfOwner) return true;
  if (comment.authorUserId && authSession?.userId && comment.authorUserId === authSession.userId) return true;
  return getVisitorOwnedCommentIds().includes(comment.id);
}

window.handleDeleteComment = async function (commentId) {
  const target = (appState.comments || []).find((c) => c.id === commentId);
  if (!target || !canDeleteComment(target)) {
    showToast('Você só pode excluir comentários na sua própria estante.', '🔒');
    return;
  }
  if (!window.confirm('Excluir este comentário permanentemente?')) return;

  appState.comments = (appState.comments || []).filter((c) => c.id !== commentId);
  saveState();
  if (activeModalBookId) {
    renderModalComments(activeModalBookId);
  }
  renderPublicShelf();
  showToast('Comentário excluído.', '🗑️');
  await deleteCommentInBackground(commentId);
};

window.handleBlockCommentAuthor = async function (rawHandle) {
  if (!isCurrentUserActiveShelfOwner()) {
    showToast('Apenas o dono da estante pode bloquear visitantes.', '🔒');
    return;
  }
  const cleanHandle = normalizeHandle(rawHandle);
  if (!cleanHandle) {
    showToast('Este visitante não informou um @usuário identificável.', '⚠️');
    return;
  }
  if (cleanHandle === normalizeHandle(appState.profile?.username)) {
    showToast('Você não pode bloquear sua própria conta.', 'ℹ️');
    return;
  }

  const currentBlocked = Array.isArray(appState.profile?.blockedUsers) ? [...appState.profile.blockedUsers] : [];
  if (!currentBlocked.includes(cleanHandle)) {
    currentBlocked.push(cleanHandle);
  }
  appState.profile = sanitizeProfile({
    ...appState.profile,
    blockedUsers: currentBlocked
  });

  commitWorkingStateToOwnerAccount();
  if (activeModalBookId) {
    renderModalComments(activeModalBookId);
  }
  renderAdminBlockedUsers();
  renderPublicShelf();
  showToast(`@${cleanHandle} bloqueado na sua estante.`, '🚫');
  await syncProfileInBackground();
};

window.unblockUserFromMyShelf = async function (rawHandle) {
  if (!authSession?.userId) return;
  const cleanHandle = normalizeHandle(rawHandle);
  if (!cleanHandle) return;

  const currentBlocked = Array.isArray(appState.profile?.blockedUsers) ? appState.profile.blockedUsers : [];
  appState.profile = sanitizeProfile({
    ...appState.profile,
    blockedUsers: currentBlocked.filter((u) => normalizeHandle(u) !== cleanHandle)
  });

  commitWorkingStateToOwnerAccount();
  if (activeModalBookId) {
    renderModalComments(activeModalBookId);
  }
  renderAdminBlockedUsers();
  renderPublicShelf();
  showToast(`@${cleanHandle} desbloqueado.`, '✅');
  await syncProfileInBackground();
};

function renderAdminBlockedUsers() {
  const listEl = document.getElementById('admin-blocked-users-list');
  if (!listEl) return;

  const blocked = Array.isArray(appState?.profile?.blockedUsers) ? appState.profile.blockedUsers : [];
  if (blocked.length === 0) {
    listEl.innerHTML = '<p class="text-xs text-stone-400 italic">Nenhum usuário bloqueado na sua estante.</p>';
    return;
  }

  listEl.innerHTML = blocked.map((handle) => `
    <div class="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-xs font-semibold text-rose-800 dark:text-rose-200">
      <span>🚫 @${escapeHtml(normalizeHandle(handle))}</span>
      <button type="button" onclick="unblockUserFromMyShelf('${escapeHtml(normalizeHandle(handle))}')"
        class="ml-1 px-1.5 py-0.5 rounded-md bg-white/80 dark:bg-stone-800 text-stone-700 dark:text-stone-200 hover:bg-stone-200 text-[10px] font-bold transition">
        Desbloquear
      </button>
    </div>
  `).join('');
}

window.handleAddComment = async function (event) {
  event.preventDefault();
  if (!activeModalBookId) return;
  const isOwner = isCurrentUserActiveShelfOwner();
  if (!isOwner && appState?.profile?.commentsDisabled) {
    renderModalVisitorArea();
    showToast('Os comentários estão pausados pelo dono desta estante.', '🔒');
    return;
  }

  const authAuthor = getAuthenticatedCommentAuthor();
  if (!authAuthor) {
    renderModalVisitorArea();
    showToast('Entre na sua conta (Google ou e-mail) para publicar comentários.', '🔐');
    return;
  }

  if (!isOwner && isHandleBlockedOnShelf(authAuthor.handle || authSession?.username, appState.profile)) {
    showToast('Você está impedido(a) de comentar nesta estante.', '🚫');
    return;
  }

  const text = document.getElementById('comment-text-input').value.trim();
  const rating = Number(document.getElementById('comment-rating-input').value) || 0;
  if (!text) return;

  const commentSecurityErr =
    findProhibitedContentReason(authAuthor.name, { blockAnyUrl: true }) ||
    findProhibitedContentReason(text, { blockAnyUrl: true });
  if (commentSecurityErr) {
    showToast(commentSecurityErr, '🛡️');
    return;
  }

  const newComment = {
    id: generateId('cmt'),
    bookId: activeModalBookId,
    authorName: authAuthor.name,
    authorHandle: authAuthor.handle || '',
    authorUserId: authAuthor.userId || '',
    text,
    rating,
    createdAt: new Date().toISOString()
  };

  addVisitorOwnedCommentId(newComment.id);
  appState.comments.unshift(newComment);
  saveState();

  document.getElementById('comment-text-input').value = '';
  document.getElementById('comment-rating-input').value = '0';

  renderModalComments(activeModalBookId);
  renderPublicShelf();
  showToast('Comentário publicado na estante!', '💬');

  await syncCommentInBackground(newComment);
};

function renderModalComments(bookId) {
  const comments = (appState.comments || []).filter(
    (c) => c.bookId === bookId && !isHandleBlockedOnShelf(c.authorHandle, appState.profile)
  );
  const countEl = document.getElementById('modal-comments-count');
  if (countEl) countEl.textContent = comments.length;
  const listEl = document.getElementById('modal-comments-list');
  if (!listEl) return;

  if (comments.length === 0) {
    listEl.innerHTML = '<p class="text-xs text-stone-400 italic py-2">Seja o primeiro leitor a deixar um comentário sobre esta obra!</p>';
    return;
  }

  const isShelfOwner = isCurrentUserActiveShelfOwner();
  const ownerSlug = normalizeHandle(appState.profile?.username);

  listEl.innerHTML = comments.map((c) => {
    const deletable = canDeleteComment(c);
    const authorNorm = normalizeHandle(c.authorHandle);
    const blockable = isShelfOwner && Boolean(authorNorm) && authorNorm !== ownerSlug;
    return `
      <div class="p-3.5 rounded-2xl bg-stone-50 dark:bg-stone-800/70 border border-stone-100 dark:border-stone-800 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="font-bold text-xs sm:text-sm text-stone-900 dark:text-white">${escapeHtml(c.authorName)}</span>
            ${c.authorHandle ? `<span class="text-xs text-amber-700 dark:text-amber-400 font-medium">${escapeHtml(c.authorHandle)}</span>` : ''}
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            ${Number(c.rating) > 0 ? renderStars(c.rating, 'w-3 h-3') : ''}
            <span class="text-[11px] text-stone-400">${escapeHtml(formatRelativeDate(c.createdAt))}</span>
            ${blockable ? `
              <button type="button" onclick="handleBlockCommentAuthor('${escapeHtml(c.authorHandle)}')"
                title="Bloquear este usuário na sua estante"
                class="px-2 py-0.5 rounded-lg bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/60 dark:hover:bg-amber-900/60 text-amber-800 dark:text-amber-300 text-[10px] font-semibold transition">
                🚫 Bloquear
              </button>
            ` : ''}
            ${deletable ? `
              <button type="button" onclick="handleDeleteComment('${escapeHtml(c.id)}')"
                title="Excluir comentário"
                class="px-2 py-0.5 rounded-lg bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 text-[10px] font-semibold transition">
                🗑️ Excluir
              </button>
            ` : ''}
          </div>
        </div>
        <p class="text-xs sm:text-sm text-stone-700 dark:text-stone-200 leading-relaxed">${escapeHtml(c.text)}</p>
      </div>
    `;
  }).join('');
}

/* ==========================================================================
   MODAL DE QR CODE & COMPARTILHAMENTO
   ========================================================================== */
window.openQrModal = function () {
  const modal = document.getElementById('qr-modal');
  const cleanUser = getCleanUsername();
  const titleEl = document.getElementById('qr-modal-title');
  if (titleEl) {
    titleEl.textContent = `Compartilhar Estante (@${cleanUser})`;
  }
  const shareUrl = getShareUrl();
  document.getElementById('share-url-input').value = shareUrl;

  const qrContainer = document.getElementById('qr-code-container');
  qrContainer.innerHTML = '';

  if (typeof window.qrcode === 'function') {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(shareUrl);
      qr.make();
      qrContainer.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
      const svg = qrContainer.querySelector('svg');
      if (svg) {
        svg.setAttribute('class', 'w-full h-full');
      }
    } catch (_) {
      renderQrFallback(qrContainer, shareUrl);
    }
  } else {
    renderQrFallback(qrContainer, shareUrl);
  }

  modal.classList.remove('hidden');
  modal.classList.add('flex');
  document.body.classList.add('overflow-hidden');
  refreshIcons();
};

function renderQrFallback(container, url) {
  container.innerHTML = `<img src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(url)}" alt="QR Code da Estante" class="w-full h-full object-contain rounded-lg" />`;
}

window.closeQrModal = function () {
  const modal = document.getElementById('qr-modal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
  document.body.classList.remove('overflow-hidden');
};

window.copyShareUrl = async function () {
  const val = document.getElementById('share-url-input').value;
  try {
    await navigator.clipboard.writeText(val);
    showToast('Link da sua estante copiado!', '🔗');
  } catch (_) {
    document.getElementById('share-url-input').select();
    document.execCommand('copy');
    showToast('Link copiado!', '🔗');
  }
};

window.downloadQrSvg = function () {
  const svg = document.querySelector('#qr-code-container svg');
  if (!svg) {
    showToast('QR Code SVG disponível apenas quando gerado localmente no navegador.', 'ℹ️');
    return;
  }
  const blob = new Blob([svg.outerHTML], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `qrcode-estante-${getCleanUsername()}.svg`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('QR Code baixado em SVG!', '📱');
};

window.handleBackdropClick = function (event, modalId) {
  if (event.target && event.target.id === modalId) {
    if (modalId === 'book-modal') closeBookModal();
    if (modalId === 'qr-modal') closeQrModal();
    if (modalId === 'auth-modal') closeAuthModal();
  }
};

/* ==========================================================================
   PAINEL ADMIN — SUB-ABA 1: BUSCA MULTI-FONTE (AMAZON / APPLE BR / GOOGLE / OL) & FORMULÁRIO
   ========================================================================== */
let adminSearchSeq = 0;
let platformExternalSearchSeq = 0;
let formCoverLookupSeq = 0;

async function searchAppleBooksBR(query) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return [];
  const endpoint = `https://itunes.apple.com/search?term=${encodeURIComponent(cleanQ)}&media=ebook&entity=ebook&country=br&limit=10`;
  const data = await fetchJsonWithTimeout(endpoint, 6000);
  const items = Array.isArray(data.results) ? data.results : [];

  return items.map((item) => {
    const rawArt = safeUrl(item.artworkUrl100 || item.artworkUrl60 || '', '');
    const hdArt = rawArt ? rawArt.replace(/\d+x\d+bb/i, '600x900bb') : '';
    const sqArt = rawArt ? rawArt.replace(/\d+x\d+bb/i, '600x600bb') : '';
    const candidates = [hdArt, sqArt, rawArt].filter(Boolean);

    return {
      title: item.trackName || 'Sem título',
      author: item.artistName || 'Autor desconhecido',
      description: stripHtmlTags(item.description || ''),
      thumbnail: hdArt || sqArt || rawArt,
      coverCandidates: candidates,
      isbn: '',
      asin: '',
      publishedDate: item.releaseDate ? String(item.releaseDate).slice(0, 10) : '',
      source: 'Amazon / Apple Books BR'
    };
  });
}

async function fetchGoodreadsAmazonCoverByIsbn(isbn) {
  if (goodreadsConsecutiveFailures >= 2) return '';
  const clean = cleanIsbn(isbn);
  const isbn13 = clean.length === 10 ? isbn10ToIsbn13(clean) : clean;
  if (!isbn13 || isbn13.length !== 13) return '';

  const cacheKey = `isbn:${isbn13}`;
  if (goodreadsCoverCache.has(cacheKey)) {
    return goodreadsCoverCache.get(cacheKey);
  }

  const promise = (async () => {
    try {
      const data = await fetchJsonWithTimeout(
        `https://bookcover.longitood.com/bookcover?isbn=${encodeURIComponent(isbn13)}`,
        1800
      );
      const url = normalizeCoverCandidateUrl(data?.url || '');
      if (url) goodreadsConsecutiveFailures = 0;
      return url;
    } catch (_) {
      goodreadsConsecutiveFailures++;
      return '';
    }
  })();

  goodreadsCoverCache.set(cacheKey, promise);
  return promise;
}

async function fetchGoodreadsAmazonCoverByTitle(title, author) {
  if (goodreadsConsecutiveFailures >= 2) return '';
  const cleanTitle = String(title || '').trim();
  const cleanAuthor = String(author || '').trim();
  if (!cleanTitle || cleanTitle === 'Sem título' || !cleanAuthor || cleanAuthor === 'Autor desconhecido') {
    return '';
  }

  const cacheKey = `title:${normalizeSearchText(cleanTitle)}::${normalizeSearchText(cleanAuthor)}`;
  if (goodreadsCoverCache.has(cacheKey)) {
    return goodreadsCoverCache.get(cacheKey);
  }

  const promise = (async () => {
    try {
      const url = `https://bookcover.longitood.com/bookcover?book_title=${encodeURIComponent(cleanTitle)}&author_name=${encodeURIComponent(cleanAuthor)}`;
      const data = await fetchJsonWithTimeout(url, 1800);
      const resolved = normalizeCoverCandidateUrl(data?.url || '');
      if (resolved) goodreadsConsecutiveFailures = 0;
      return resolved;
    } catch (_) {
      goodreadsConsecutiveFailures++;
      return '';
    }
  })();

  goodreadsCoverCache.set(cacheKey, promise);
  return promise;
}

async function fetchGoodreadsAmazonCover({ title = '', author = '', isbn = '' } = {}) {
  const byIsbn = await fetchGoodreadsAmazonCoverByIsbn(isbn);
  if (byIsbn) return byIsbn;
  return fetchGoodreadsAmazonCoverByTitle(title, author);
}

async function searchBrasilApiIsbn(isbn) {
  const clean = cleanIsbn(isbn);
  if (!clean) return [];
  const data = await fetchJsonWithTimeout(`https://brasilapi.com.br/api/isbn/v1/${encodeURIComponent(clean)}`, 5500);
  if (!data || !data.title) return [];

  const title = [data.title, data.subtitle].filter(Boolean).join(': ').trim() || 'Sem título';
  const author = Array.isArray(data.authors) && data.authors.length ? data.authors.join(', ') : 'Autor desconhecido';
  const resolvedIsbn = cleanIsbn(data.isbn) || clean;
  const asin = isbn13ToIsbn10(resolvedIsbn);
  const directCover = normalizeCoverCandidateUrl(data.cover_url || '');
  const olFallback = `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(resolvedIsbn)}-L.jpg?default=false`;
  const candidates = [
    ...buildAmazonDirectCoverCandidates(asin || resolvedIsbn),
    directCover,
    olFallback
  ].filter(Boolean);

  return [{
    title,
    author,
    description: stripHtmlTags(data.synopsis || ''),
    thumbnail: directCover || candidates[0] || '',
    coverCandidates: candidates,
    isbn: resolvedIsbn,
    asin,
    publishedDate: data.year ? String(data.year) : '',
    source: 'BrasilAPI / ISBN'
  }];
}

function parseGoogleBookItems(items = []) {
  return items.map((item) => {
    const info = item.volumeInfo || {};
    const imageLinks = info.imageLinks || {};
    const rawThumb = imageLinks.thumbnail || imageLinks.smallThumbnail || '';
    const thumb = normalizeCoverCandidateUrl(rawThumb);
    const highResVariants = [
      normalizeCoverCandidateUrl(imageLinks.extraLarge || ''),
      normalizeCoverCandidateUrl(imageLinks.large || ''),
      normalizeCoverCandidateUrl(imageLinks.medium || ''),
      thumb && /([?&])zoom=\d+/i.test(thumb) ? thumb.replace(/([?&])zoom=\d+/i, '$1zoom=2') : '',
      thumb
    ].filter(Boolean);

    const identifiers = Array.isArray(info.industryIdentifiers) ? info.industryIdentifiers : [];
    const isbn13 = identifiers.find((id) => id.type === 'ISBN_13');
    const isbn10 = identifiers.find((id) => id.type === 'ISBN_10');
    const isbn = cleanIsbn((isbn13 || isbn10 || {}).identifier || '');
    const asin = (isbn10 && cleanIsbn(isbn10.identifier)) || isbn13ToIsbn10(isbn);
    const olFallback = isbn ? `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(isbn)}-L.jpg?default=false` : '';

    const coverCandidates = [
      ...buildAmazonDirectCoverCandidates(asin || isbn),
      ...highResVariants,
      olFallback
    ].filter(Boolean);

    return {
      title: info.title || 'Sem título',
      author: Array.isArray(info.authors) && info.authors.length ? info.authors.join(', ') : 'Autor desconhecido',
      description: stripHtmlTags(info.description || ''),
      thumbnail: highResVariants[0] || thumb || olFallback || '',
      coverCandidates,
      isbn,
      asin,
      publishedDate: info.publishedDate || '',
      source: 'Google Books'
    };
  });
}

async function searchGoogleBooks(query) {
  const raw = String(query || '').trim();
  if (!raw) return [];

  const isbnQuery = raw.replace(/^isbn:/i, '');
  const detectedIsbn = cleanIsbn(isbnQuery);

  if (detectedIsbn) {
    const endpoint = `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(detectedIsbn)}&maxResults=8`;
    const data = await fetchJsonWithTimeout(endpoint, 6000);
    return parseGoogleBookItems(Array.isArray(data.items) ? data.items : []);
  }

  const ptEndpoint = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(raw)}&langRestrict=pt&maxResults=8`;
  const allEndpoint = `https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(raw)}&maxResults=8`;
  const [ptRes, allRes] = await Promise.allSettled([
    fetchJsonWithTimeout(ptEndpoint, 6000),
    fetchJsonWithTimeout(allEndpoint, 6000)
  ]);

  if (ptRes.status === 'rejected' && allRes.status === 'rejected') {
    throw ptRes.reason || allRes.reason;
  }

  const ptItems = ptRes.status === 'fulfilled' && Array.isArray(ptRes.value?.items) ? parseGoogleBookItems(ptRes.value.items) : [];
  const allItems = allRes.status === 'fulfilled' && Array.isArray(allRes.value?.items) ? parseGoogleBookItems(allRes.value.items) : [];
  return mergeUniqueBookResults(ptItems, allItems, 10);
}

async function searchOpenLibrary(query) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return [];
  const endpoint = `https://openlibrary.org/search.json?q=${encodeURIComponent(cleanQ)}&limit=8&fields=key,title,author_name,first_publish_year,isbn,cover_i,first_sentence,id_amazon`;
  const data = await fetchJsonWithTimeout(endpoint, 6500);
  const docs = Array.isArray(data.docs) ? data.docs : [];

  return docs.map((doc) => {
    const isbnList = Array.isArray(doc.isbn) ? doc.isbn.map((i) => cleanIsbn(i)).filter(Boolean) : [];
    const isbn13 = isbnList.find((i) => i.length === 13 && i.startsWith('978')) || isbnList.find((i) => i.length === 13) || '';
    const isbn = isbn13 || isbnList[0] || '';
    const amazonIds = Array.isArray(doc.id_amazon) ? doc.id_amazon.map((a) => String(a || '').trim().toUpperCase()).filter(Boolean) : [];
    const asin = amazonIds[0] || isbn13ToIsbn10(isbn);

    const olById = doc.cover_i ? `https://covers.openlibrary.org/b/id/${encodeURIComponent(doc.cover_i)}-L.jpg?default=false` : '';
    const olByIsbn = isbn ? `https://covers.openlibrary.org/b/isbn/${encodeURIComponent(isbn)}-L.jpg?default=false` : '';

    const coverCandidates = [
      ...buildAmazonDirectCoverCandidates(asin || isbn),
      olById,
      olByIsbn
    ].filter(Boolean);

    let description = '';
    if (typeof doc.first_sentence === 'string') {
      description = doc.first_sentence;
    } else if (Array.isArray(doc.first_sentence) && doc.first_sentence.length) {
      description = String(doc.first_sentence[0]);
    } else if (doc.first_sentence && typeof doc.first_sentence === 'object' && doc.first_sentence.value) {
      description = String(doc.first_sentence.value);
    }

    return {
      title: doc.title || 'Sem título',
      author: Array.isArray(doc.author_name) && doc.author_name.length ? doc.author_name.join(', ') : 'Autor desconhecido',
      description: stripHtmlTags(description),
      thumbnail: olById || olByIsbn || coverCandidates[0] || '',
      coverCandidates,
      isbn,
      asin,
      publishedDate: doc.first_publish_year ? String(doc.first_publish_year) : '',
      source: 'Open Library'
    };
  });
}

function getBookMatchSignature(book) {
  const baseTitle = normalizeSearchText(book?.title || '')
    .split(/[:(\[]/)[0]
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const firstAuthor = normalizeSearchText(book?.author || '').split(',')[0].trim();
  const authorParts = firstAuthor.split(/\s+/).filter(Boolean);
  const lastSurname = authorParts[authorParts.length - 1] || '';
  return { baseTitle, lastSurname };
}

function mergeUniqueBookResults(primary, secondary, limit = 8) {
  const merged = [...primary];
  const seen = new Set(
    primary.map((b) => {
      const sig = getBookMatchSignature(b);
      return `${sig.baseTitle}::${sig.lastSurname}`;
    })
  );

  for (const item of secondary) {
    if (merged.length >= limit) break;
    const sig = getBookMatchSignature(item);
    const key = `${sig.baseTitle}::${sig.lastSurname}`;
    const duplicateIsbn = item.isbn && merged.some((m) => m.isbn && m.isbn === item.isbn);
    if (!seen.has(key) && !duplicateIsbn) {
      seen.add(key);
      merged.push(item);
    }
  }
  return merged;
}

function mergeAndEnrichBookResults(sourceBuckets, parsedInput = {}, limit = 10) {
  const merged = [];

  const findExistingMatch = (item) => {
    const itemIsbn = cleanIsbn(item.isbn);
    const itemSig = getBookMatchSignature(item);
    return merged.find((existing) => {
      const exIsbn = cleanIsbn(existing.isbn);
      if (itemIsbn && exIsbn && itemIsbn === exIsbn) return true;
      const exSig = getBookMatchSignature(existing);
      if (!itemSig.baseTitle || !exSig.baseTitle) return false;
      if (itemSig.baseTitle !== exSig.baseTitle) return false;
      if (!itemSig.lastSurname || !exSig.lastSurname || itemSig.lastSurname === 'desconhecido' || exSig.lastSurname === 'desconhecido') {
        return true;
      }
      return itemSig.lastSurname === exSig.lastSurname;
    });
  };

  for (const bucket of sourceBuckets) {
    for (const rawItem of bucket) {
      const item = {
        ...rawItem,
        isbn: cleanIsbn(rawItem.isbn),
        asin: rawItem.asin || (rawItem.isbn ? isbn13ToIsbn10(rawItem.isbn) : ''),
        coverCandidates: Array.isArray(rawItem.coverCandidates) ? [...rawItem.coverCandidates] : []
      };

      const existing = findExistingMatch(item);
      if (existing) {
        if (!existing.isbn && item.isbn) existing.isbn = item.isbn;
        if (!existing.asin && item.asin) existing.asin = item.asin;
        if ((!existing.author || existing.author === 'Autor desconhecido') && item.author && item.author !== 'Autor desconhecido') {
          existing.author = item.author;
        }
        if ((item.description || '').length > (existing.description || '').length) {
          existing.description = item.description;
        }
        if (!existing.publishedDate && item.publishedDate) {
          existing.publishedDate = item.publishedDate;
        }
        existing.coverCandidates = buildOrderedCoverCandidates({
          ...existing,
          coverCandidates: [...existing.coverCandidates, ...item.coverCandidates, item.thumbnail]
        });
        if (item.source && !existing.source.includes(item.source)) {
          existing.source = `${existing.source} + ${item.source}`;
        }
        if (!existing.thumbnail && item.thumbnail) {
          existing.thumbnail = item.thumbnail;
        }
      } else if (merged.length < limit) {
        item.coverCandidates = buildOrderedCoverCandidates(item);
        merged.push(item);
      }
    }
  }

  if (parsedInput.asin && merged[0]) {
    if (!merged[0].asin) merged[0].asin = parsedInput.asin;
    if (!merged[0].isbn && parsedInput.isbn13) merged[0].isbn = parsedInput.isbn13;
    merged[0].coverCandidates = buildOrderedCoverCandidates(merged[0]);
  }

  return merged;
}

async function searchBooksMultiSource(rawQuery) {
  const parsed = parseAmazonInput(rawQuery);
  const effectiveIsbn = parsed.isbn13 || parsed.isbn10 || '';
  const effectiveText = parsed.slugQuery || (!parsed.isAmazonUrl ? String(rawQuery || '').trim() : '');

  if (parsed.isAmazonUrl && !parsed.asin && !effectiveIsbn && !effectiveText) {
    return { books: [], parsed, allFailed: false };
  }

  const googleQuery = effectiveIsbn ? `isbn:${effectiveIsbn}` : effectiveText;
  const openLibQuery = effectiveIsbn || effectiveText;
  const appleQuery = effectiveText || effectiveIsbn;

  const [brRes, appleRes, googleRes, olRes] = await Promise.allSettled([
    effectiveIsbn ? searchBrasilApiIsbn(effectiveIsbn) : Promise.resolve([]),
    appleQuery ? searchAppleBooksBR(appleQuery) : Promise.resolve([]),
    googleQuery ? searchGoogleBooks(googleQuery) : Promise.resolve([]),
    openLibQuery ? searchOpenLibrary(openLibQuery) : Promise.resolve([])
  ]);

  const brBooks = brRes.status === 'fulfilled' ? brRes.value : [];
  let appleBooks = appleRes.status === 'fulfilled' ? appleRes.value : [];
  let googleBooks = googleRes.status === 'fulfilled' ? googleRes.value : [];
  const olBooks = olRes.status === 'fulfilled' ? olRes.value : [];

  // Se pesquisou apenas por ISBN e Google não trouxe nada, tenta pelo texto extraído ou título da BrasilAPI/OL
  const discoveredBook = brBooks[0] || googleBooks[0] || olBooks[0];
  if (effectiveIsbn && appleBooks.length === 0 && discoveredBook && discoveredBook.title && discoveredBook.title !== 'Sem título') {
    const titleAuthorQ = [
      discoveredBook.title,
      discoveredBook.author && discoveredBook.author !== 'Autor desconhecido' ? discoveredBook.author : ''
    ].filter(Boolean).join(' ');
    if (titleAuthorQ) {
      const [extraApple, extraGoogle] = await Promise.allSettled([
        searchAppleBooksBR(titleAuthorQ),
        googleBooks.length === 0 ? searchGoogleBooks(titleAuthorQ) : Promise.resolve(googleBooks)
      ]);
      if (extraApple.status === 'fulfilled') appleBooks = extraApple.value;
      if (extraGoogle.status === 'fulfilled' && googleBooks.length === 0) googleBooks = extraGoogle.value;
    }
  }

  let books = mergeAndEnrichBookResults([brBooks, appleBooks, googleBooks, olBooks], parsed, 10);

  // Caso o usuário tenha colado um ASIN Kindle sem slug de título e os catálogos não retornaram, tenta capa direta da Amazon
  if (books.length === 0 && parsed.asin) {
    const directCandidates = buildAmazonDirectCoverCandidates(parsed.asin);
    let foundDirect = '';
    for (const candidate of directCandidates) {
      const ok = await probeImageUrl(candidate);
      if (ok) {
        foundDirect = ok;
        break;
      }
    }
    if (foundDirect) {
      books = [{
        title: effectiveText || `Livro Amazon (${parsed.asin})`,
        author: 'Autor desconhecido',
        description: '',
        thumbnail: foundDirect,
        coverCandidates: [foundDirect, ...directCandidates],
        isbn: effectiveIsbn,
        asin: parsed.asin,
        publishedDate: '',
        source: 'Amazon CDN'
      }];
    }
  }

  const allFailed = [brRes, appleRes, googleRes, olRes].every((r) => r.status === 'rejected');
  return { books, parsed, allFailed };
}

async function resolveBestCoversForResults(books, onCoverUpdated) {
  if (!Array.isArray(books) || books.length === 0) return;

  const concurrency = 4;
  let cursor = 0;

  async function worker() {
    while (cursor < books.length) {
      const idx = cursor++;
      const book = books[idx];
      if (!book) continue;
      try {
        const resolvedUrl = await resolveBestCoverForBook({
          title: book.title,
          author: book.author,
          isbn: book.isbn || '',
          asin: book.asin || '',
          coverCandidates: book.coverCandidates || [],
          thumbnail: book.thumbnail || ''
        });
        if (resolvedUrl) {
          onCoverUpdated(idx, resolvedUrl);
        }
      } catch (_) {}
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, books.length) }, () => worker()));
}

window.handleGoogleBooksSearch = async function (event) {
  event.preventDefault();
  const query = document.getElementById('google-books-query').value.trim();
  if (!query) return;

  const mySeq = ++adminSearchSeq;
  const statusEl = document.getElementById('google-books-status');
  const resultsEl = document.getElementById('google-books-results');
  const btn = document.getElementById('btn-google-search');

  statusEl.classList.remove('hidden');
  statusEl.textContent = 'Buscando obras e capas na Amazon, Apple Books BR, Google Books e Open Library...';
  resultsEl.innerHTML = '';
  btn.disabled = true;

  try {
    const { books, parsed, allFailed } = await searchBooksMultiSource(query);
    if (mySeq !== adminSearchSeq) return;

    lastBookSearchResults = books;

    if (books.length === 0) {
      if (parsed.isAmazonUrl && !parsed.asin && !parsed.slugQuery) {
        statusEl.textContent = 'Link encurtado da Amazon sem ASIN visível. Cole o link completo (amazon.com.br/.../dp/...) ou busque pelo título/ISBN.';
      } else if (allFailed) {
        statusEl.textContent = 'Não foi possível consultar os catálogos externos no momento. Preencha os campos manualmente abaixo.';
      } else {
        statusEl.textContent = 'Nenhum livro encontrado nas bases consultadas. Tente outro termo ou preencha os campos manualmente abaixo.';
      }
      return;
    }

    statusEl.textContent = `${books.length} resultados encontrados. Verificando melhores capas da Amazon... Clique em "Usar este livro" para preencher abaixo:`;
    resultsEl.innerHTML = books.map((book, idx) => {
      const thumb = safeUrl(book.thumbnail, '') || buildFallbackCoverDataUri(book.title, book.author);
      const amazonHref = buildAmazonUrl(book);
      const isAmazonOrApple = /Amazon|Apple|BrasilAPI/i.test(book.source || '');
      const sourceBadgeClass = isAmazonOrApple
        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
        : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300';

      return `
        <div class="flex gap-3.5 p-3 rounded-2xl bg-stone-50 dark:bg-stone-800/70 border border-stone-200/80 dark:border-stone-700/80 items-start">
          <img src="${escapeHtml(thumb)}" alt="${escapeHtml(book.title)}"
            ${renderBookCoverImgAttrs(book, `search-result-cover-${idx}`)}
            class="w-16 h-24 rounded-lg object-cover shadow-sm shrink-0 bg-stone-200 dark:bg-stone-700" />
          <div class="flex-1 min-w-0 space-y-1">
            <div class="flex items-start justify-between gap-2">
              <h4 class="font-bold text-sm text-stone-900 dark:text-white line-clamp-2 leading-snug">${escapeHtml(book.title)}</h4>
              <span class="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full ${sourceBadgeClass}">${escapeHtml(book.source || 'Catálogo')}</span>
            </div>
            <p class="text-xs text-stone-500 dark:text-stone-400 truncate">
              ${escapeHtml(book.author)}${book.publishedDate ? ` • ${escapeHtml(String(book.publishedDate).slice(0, 4))}` : ''}${book.isbn ? ` • ISBN ${escapeHtml(book.isbn)}` : ''}
            </p>
            <p class="text-[11px] text-stone-500 dark:text-stone-400 line-clamp-2">${escapeHtml(book.description || 'Sem sinopse na base.')}</p>
            <div class="mt-1.5 flex flex-wrap items-center gap-2">
              <button type="button" onclick="selectGoogleBook(${idx})"
                class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition">
                <span>Usar este livro</span>
              </button>
              <a href="${escapeHtml(amazonHref)}" target="_blank" rel="noopener noreferrer"
                class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 dark:bg-amber-950/60 dark:hover:bg-amber-900/70 text-amber-900 dark:text-amber-200 text-xs font-semibold transition">
                <span>Ver na Amazon</span>
              </a>
            </div>
          </div>
        </div>
      `;
    }).join('');

    void resolveBestCoversForResults(books, (idx, resolvedUrl) => {
      if (mySeq !== adminSearchSeq || !lastBookSearchResults[idx] || !resolvedUrl) return;
      lastBookSearchResults[idx].thumbnail = resolvedUrl;
      const imgEl = document.getElementById(`search-result-cover-${idx}`);
      if (imgEl) {
        imgEl.dataset.fallbackApplied = '1';
        imgEl.dataset.healingApplied = '1';
        imgEl.src = resolvedUrl;
      }
    }).then(() => {
      if (mySeq === adminSearchSeq && statusEl && lastBookSearchResults.length > 0) {
        statusEl.textContent = `${lastBookSearchResults.length} resultados encontrados. Clique em "Usar este livro" para preencher o formulário abaixo:`;
      }
    });
  } catch (err) {
    if (mySeq === adminSearchSeq) {
      statusEl.textContent = `Não foi possível consultar as bases de livros (${err.message}). Você pode preencher os campos manualmente abaixo.`;
    }
  } finally {
    if (mySeq === adminSearchSeq) {
      btn.disabled = false;
    }
  }
};

function fillBookFormFromResult(picked) {
  if (!picked) return;
  const seq = ++formCoverLookupSeq;
  document.getElementById('book-title').value = picked.title || '';
  document.getElementById('book-author').value = picked.author || '';
  document.getElementById('book-cover').value = picked.thumbnail || '';
  document.getElementById('book-synopsis').value = picked.description || '';
  document.getElementById('book-isbn').value = picked.isbn || '';
  updateCoverPreview(picked.thumbnail || '');
  renderFormCoverGallery([], '');

  const rawCandidates = (Array.isArray(picked.coverCandidates) ? picked.coverCandidates : [])
    .filter((u) => u && !u.startsWith('data:image/'))
    .slice(0, 8);

  if (rawCandidates.length > 0) {
    void Promise.all(rawCandidates.map((u) => probeImageUrl(u))).then((probed) => {
      if (seq !== formCoverLookupSeq) return;
      const validEntries = [];
      const seen = new Set();
      for (const validUrl of probed) {
        if (validUrl && !seen.has(validUrl)) {
          seen.add(validUrl);
          validEntries.push({ url: validUrl, source: classifyCoverSource(validUrl) });
        }
      }
      if (validEntries.length > 1) {
        renderFormCoverGallery(validEntries, 'Outras capas verificadas para esta obra (clique para alternar):');
      }
    });
  }

  document.getElementById('book-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  showToast(`Dados importados (${picked.source || 'Catálogo'})! Escolha a prateleira e salve.`, '📚');
}

window.selectGoogleBook = function (index) {
  fillBookFormFromResult(lastBookSearchResults[index]);
};

function renderFormCoverGallery(items = [], statusMessage = '', isError = false) {
  const galleryEl = document.getElementById('book-cover-gallery');
  if (!galleryEl) return;

  lastFormCoverGallery = Array.isArray(items) ? items : [];

  if (!statusMessage && lastFormCoverGallery.length === 0) {
    galleryEl.classList.add('hidden');
    galleryEl.innerHTML = '';
    return;
  }

  galleryEl.classList.remove('hidden');
  const currentCover = (document.getElementById('book-cover')?.value || '').trim();

  const headerHtml = statusMessage
    ? `<p class="text-[11px] font-semibold ${isError ? 'text-rose-600 dark:text-rose-400' : 'text-stone-600 dark:text-stone-300'}">${escapeHtml(statusMessage)}</p>`
    : '';

  const thumbsHtml = lastFormCoverGallery.length > 0
    ? `<div class="flex flex-wrap gap-2.5 pt-1">
        ${lastFormCoverGallery.map((entry, idx) => {
          const isSelected = currentCover === entry.url;
          return `
            <button type="button" onclick="selectFormCoverFromGallery(${idx})"
              class="group flex flex-col items-center gap-1 p-1.5 rounded-xl border transition text-center w-20 ${
                isSelected
                  ? 'border-amber-500 bg-amber-50 dark:bg-amber-950/40 ring-2 ring-amber-400/40'
                  : 'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 hover:border-amber-400'
              }">
              <img src="${escapeHtml(entry.url)}" alt="${escapeHtml(entry.source)}"
                class="w-14 h-20 object-cover rounded-lg bg-stone-200 dark:bg-stone-800 shadow-xs" />
              <span class="text-[10px] font-semibold text-stone-600 dark:text-stone-300 line-clamp-1 w-full">${escapeHtml(entry.source)}</span>
            </button>
          `;
        }).join('')}
      </div>`
    : '';

  galleryEl.innerHTML = headerHtml + thumbsHtml;
}

window.selectFormCoverFromGallery = function (index) {
  const entry = lastFormCoverGallery[index];
  if (!entry) return;
  document.getElementById('book-cover').value = entry.url;
  updateCoverPreview(entry.url);
  renderFormCoverGallery(lastFormCoverGallery, `Capa selecionada (${entry.source}). Clique em "Salvar na Estante" para confirmar.`);
  showToast(`Capa (${entry.source}) aplicada ao formulário!`, '🖼️');
};

window.handleBookCoverInput = async function (rawValue) {
  const value = String(rawValue || '').trim();
  const parsed = parseAmazonInput(value);

  if (!parsed.isAmazonUrl) {
    updateCoverPreview(value);
    return;
  }

  // Evita carregar página HTML da Amazon diretamente como <img>
  updateCoverPreview('');
  const seq = ++formCoverLookupSeq;
  renderFormCoverGallery([], '🔎 Link da Amazon detectado! Extraindo capa oficial e dados do livro...');

  try {
    const titleVal = document.getElementById('book-title').value.trim();
    const authorVal = document.getElementById('book-author').value.trim();
    const isbnVal = document.getElementById('book-isbn').value.trim();

    const { books } = await searchBooksMultiSource(value);
    if (seq !== formCoverLookupSeq) return;

    const first = books[0];
    if (first) {
      if (!titleVal && first.title && first.title !== 'Sem título') {
        document.getElementById('book-title').value = first.title;
      }
      if (!authorVal && first.author && first.author !== 'Autor desconhecido') {
        document.getElementById('book-author').value = first.author;
      }
      if (!document.getElementById('book-synopsis').value.trim() && first.description) {
        document.getElementById('book-synopsis').value = first.description;
      }
      if (!isbnVal && first.isbn) {
        document.getElementById('book-isbn').value = first.isbn;
      }
    }

    const gallery = await resolveCoverGalleryForBook({
      title: first?.title || titleVal || parsed.slugQuery,
      author: first?.author || authorVal,
      isbn: first?.isbn || parsed.isbn13 || parsed.isbn10 || isbnVal,
      asin: first?.asin || parsed.asin
    });
    if (seq !== formCoverLookupSeq) return;

    if (gallery.length > 0) {
      document.getElementById('book-cover').value = gallery[0].url;
      updateCoverPreview(gallery[0].url);
      renderFormCoverGallery(gallery, `${gallery.length} ${gallery.length === 1 ? 'capa encontrada' : 'capas encontradas'} para o link da Amazon. Clique para escolher:`);
      showToast('Capa extraída a partir do link da Amazon!', '🖼️');
    } else {
      renderFormCoverGallery([], 'Não foi possível extrair uma capa deste link da Amazon (links curtos como a.co não expõem o ASIN). Digite o título acima e clique em "Buscar Capas na Amazon".', true);
    }
  } catch (err) {
    if (seq === formCoverLookupSeq) {
      renderFormCoverGallery([], `Erro ao processar link da Amazon: ${err.message}`, true);
    }
  }
};

window.handleFetchCoverGalleryForForm = async function () {
  const title = document.getElementById('book-title').value.trim();
  const author = document.getElementById('book-author').value.trim();
  const isbn = document.getElementById('book-isbn').value.trim();
  const coverField = document.getElementById('book-cover').value.trim();
  const parsed = parseAmazonInput(coverField);

  const effectiveTitle = title || parsed.slugQuery;
  const effectiveIsbn = isbn || parsed.isbn13 || parsed.isbn10;
  const effectiveAsin = parsed.asin;

  if (!effectiveTitle && !effectiveIsbn && !effectiveAsin) {
    showToast('Digite o título do livro, ISBN ou cole um link da Amazon primeiro.', 'ℹ️');
    return;
  }

  const seq = ++formCoverLookupSeq;
  const btn = document.getElementById('btn-fetch-amazon-covers');
  if (btn) btn.disabled = true;
  renderFormCoverGallery([], '🔎 Buscando capas na Amazon CDN, Apple Books BR, Google Books e Open Library...');

  try {
    const gallery = await resolveCoverGalleryForBook({
      title: effectiveTitle,
      author,
      isbn: effectiveIsbn,
      asin: effectiveAsin
    });
    if (seq !== formCoverLookupSeq) return;

    if (gallery.length === 0) {
      renderFormCoverGallery([], 'Nenhuma capa externa válida encontrada. Você pode colar manualmente uma URL direta de imagem (.jpg/.png).', true);
      return;
    }

    if (!coverField || parsed.isAmazonUrl) {
      document.getElementById('book-cover').value = gallery[0].url;
      updateCoverPreview(gallery[0].url);
    }

    renderFormCoverGallery(gallery, `${gallery.length} ${gallery.length === 1 ? 'capa verificada encontrada' : 'capas verificadas encontradas'}. Clique em uma miniatura para aplicar:`);
  } catch (err) {
    if (seq === formCoverLookupSeq) {
      renderFormCoverGallery([], `Falha ao buscar capas: ${err.message}`, true);
    }
  } finally {
    if (btn) btn.disabled = false;
  }
};

window.updateCoverPreview = function (url) {
  const img = document.getElementById('book-cover-preview');
  const placeholder = document.getElementById('book-cover-placeholder');
  if (!img || !placeholder) return;

  const parsed = parseAmazonInput(url);
  if (parsed.isAmazonUrl) {
    img.src = '';
    img.classList.add('hidden');
    placeholder.classList.remove('hidden');
    return;
  }

  const clean = normalizeCoverCandidateUrl(url);
  if (clean) {
    img.referrerPolicy = 'no-referrer';
    img.onload = function () {
      if (!img.src.startsWith('data:image/') && (img.naturalWidth <= 20 || img.naturalHeight <= 20)) {
        img.classList.add('hidden');
        placeholder.classList.remove('hidden');
      } else {
        img.classList.remove('hidden');
        placeholder.classList.add('hidden');
      }
    };
    img.onerror = function () {
      img.classList.add('hidden');
      placeholder.classList.remove('hidden');
    };
    img.src = clean;
    img.classList.remove('hidden');
    placeholder.classList.add('hidden');
  } else {
    img.onload = null;
    img.onerror = null;
    img.src = '';
    img.classList.add('hidden');
    placeholder.classList.remove('hidden');
  }
};

window.toggleBookShelfFields = function () {
  const shelfEl = document.getElementById('book-shelf');
  const ratingWrap = document.getElementById('field-rating-wrapper');
  const progressWrap = document.getElementById('field-progress-wrapper');
  if (!shelfEl || !ratingWrap || !progressWrap) return;

  const shelf = shelfEl.value;
  progressWrap.classList.toggle('hidden', shelf !== 'reading');
  ratingWrap.classList.toggle('opacity-50', shelf === 'wishlist');
};

window.resetBookForm = function () {
  formCoverLookupSeq++;
  const form = document.getElementById('book-form');
  if (!form) return;
  form.reset();
  document.getElementById('book-id').value = '';
  document.getElementById('book-isbn').value = '';
  const tagEl = document.getElementById('book-tag');
  if (tagEl) tagEl.value = '';
  document.getElementById('book-progress').value = 50;
  document.getElementById('book-progress-value').textContent = '50%';
  const superEl = document.getElementById('book-super-indico');
  if (superEl) superEl.checked = false;
  document.getElementById('book-form-heading').textContent = 'Adicionar Livro à Estante';
  document.getElementById('book-form-submit-label').textContent = 'Salvar na Estante';
  document.getElementById('btn-cancel-edit').classList.add('hidden');
  renderFormCoverGallery([], '');
  updateCoverPreview('');
  toggleBookShelfFields();
};

window.handleSaveBook = async function (event) {
  event.preventDefault();
  if (!authSession) {
    openAuthModal('login');
    return;
  }

  const id = document.getElementById('book-id').value.trim();
  const title = document.getElementById('book-title').value.trim();
  const author = document.getElementById('book-author').value.trim();
  if (!title || !author) return;

  const rawCoverUrl = document.getElementById('book-cover').value.trim();
  const rawBookTag = String(document.getElementById('book-tag')?.value || '').trim().slice(0, 48);
  const rawSynopsis = document.getElementById('book-synopsis').value.trim();
  const rawReview = document.getElementById('book-review').value.trim();

  const bookSecurityErr =
    findProhibitedContentReason(title, { blockAnyUrl: true }) ||
    findProhibitedContentReason(author, { blockAnyUrl: true }) ||
    findProhibitedContentReason(rawBookTag, { blockAnyUrl: true }) ||
    findProhibitedContentReason(rawSynopsis) ||
    findProhibitedContentReason(rawReview);
  if (bookSecurityErr) {
    showToast(bookSecurityErr, '🛡️');
    return;
  }

  let validatedCoverUrl = rawCoverUrl;
  if (rawCoverUrl && !/^data:image\//i.test(rawCoverUrl)) {
    const cleanCover = safeExternalHttpUrl(rawCoverUrl);
    if (!cleanCover) {
      showToast('URL da capa inválida ou bloqueada por segurança.', '🛡️');
      return;
    }
    validatedCoverUrl = cleanCover;
  }

  const shelf = document.getElementById('book-shelf').value;
  const bookObj = sanitizeBook({
    id: id || generateId('book'),
    title,
    author,
    coverUrl: validatedCoverUrl,
    shelf,
    rating: shelf === 'wishlist' ? 0 : (Number(document.getElementById('book-rating').value) || 0),
    progress: shelf === 'reading' ? (Number(document.getElementById('book-progress').value) || 0) : (shelf === 'read' ? 100 : 0),
    synopsis: rawSynopsis,
    review: rawReview,
    isbn: document.getElementById('book-isbn').value.trim(),
    bookTag: rawBookTag,
    superIndico: Boolean(document.getElementById('book-super-indico')?.checked),
    createdAt: new Date().toISOString()
  });

  if (id) {
    const idx = appState.books.findIndex((b) => b.id === id);
    if (idx !== -1) {
      bookObj.createdAt = appState.books[idx].createdAt || bookObj.createdAt;
      appState.books[idx] = bookObj;
    } else {
      appState.books.unshift(bookObj);
    }
  } else {
    appState.books.unshift(bookObj);
  }

  commitWorkingStateToOwnerAccount();
  resetBookForm();
  renderAll();
  showToast(id ? 'Livro atualizado na estante!' : 'Livro adicionado à estante!', '✅');

  await syncBookInBackground(bookObj);
  await syncProfileInBackground();
};

/* ==========================================================================
   PAINEL ADMIN — SUB-ABA 2: GERENCIAR ACERVO
   ========================================================================== */
function renderAdminCatalog() {
  const listEl = document.getElementById('admin-catalog-list');
  const countEl = document.getElementById('admin-books-count');
  if (!listEl) return;

  const books = appState.books || [];
  if (countEl) countEl.textContent = books.length;

  if (books.length === 0) {
    listEl.innerHTML = '<p class="py-8 text-center text-sm text-stone-400">Seu acervo está vazio. Use a aba "Buscar Livros &amp; Adicionar" para cadastrar seu primeiro livro.</p>';
    return;
  }

  listEl.innerHTML = books.map((book) => {
    const coverSrc = safeUrl(book.coverUrl, '') || buildFallbackCoverDataUri(book.title, book.author);
    const isSuper = Boolean(book.superIndico);
    return `
      <div class="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div class="flex items-center gap-3.5 min-w-0">
          <img src="${escapeHtml(coverSrc)}" alt="${escapeHtml(book.title)}"
            ${renderBookCoverImgAttrs(book)}
            class="w-12 h-18 aspect-[2/3] rounded-lg object-cover shadow-sm shrink-0 bg-stone-200 dark:bg-stone-800" />
          <div class="min-w-0">
            <div class="flex flex-wrap items-center gap-2">
              <h4 class="font-bold text-sm sm:text-base text-stone-900 dark:text-white truncate">${escapeHtml(book.title)}</h4>
              ${isSuper ? '<span class="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-300/90 text-stone-950 text-[10px] font-bold">🏆 Super Indico</span>' : ''}
              ${renderBookTagBadge(book, true)}
            </div>
            <p class="text-xs text-stone-500 dark:text-stone-400 truncate">${escapeHtml(book.author)}</p>
            <div class="mt-1 flex items-center gap-2">
              ${Number(book.rating) > 0 ? renderStars(book.rating, 'w-3 h-3') : ''}
              <span class="text-[11px] text-stone-400">${getCommentsCountForBook(book.id)} comentários</span>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2 shrink-0">
          <button type="button" onclick="toggleBookSuperIndico('${escapeHtml(book.id)}')"
            title="Marcar ou desmarcar selo 🏆 Super Indico"
            class="px-3 py-1.5 rounded-xl text-xs font-bold transition ${
              isSuper
                ? 'bg-amber-400 hover:bg-amber-500 text-stone-950 shadow-xs'
                : 'bg-stone-100 hover:bg-amber-50 dark:bg-stone-800 dark:hover:bg-amber-950/40 text-stone-700 dark:text-stone-200 border border-stone-200 dark:border-stone-700'
            }">
            ${isSuper ? '🏆 Super Indico' : '☆ Super Indico'}
          </button>

          <select aria-label="Alterar prateleira de ${escapeHtml(book.title)}"
            onchange="quickChangeShelf('${escapeHtml(book.id)}', this.value)"
            class="px-2.5 py-1.5 rounded-xl bg-stone-100 dark:bg-stone-800 border border-stone-200 dark:border-stone-700 text-xs font-semibold">
            <option value="reading" ${book.shelf === 'reading' ? 'selected' : ''}>📖 Lendo Agora</option>
            <option value="read" ${book.shelf === 'read' ? 'selected' : ''}>⭐ Já Lidos</option>
            <option value="wishlist" ${book.shelf === 'wishlist' ? 'selected' : ''}>🎯 Quero Ler</option>
          </select>

          <button type="button" onclick="editBook('${escapeHtml(book.id)}')"
            class="px-3 py-1.5 rounded-xl bg-stone-100 hover:bg-stone-200 dark:bg-stone-800 dark:hover:bg-stone-700 text-xs font-semibold transition">
            Editar
          </button>
          <button type="button" onclick="deleteBook('${escapeHtml(book.id)}')"
            class="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/50 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-semibold transition">
            Excluir
          </button>
        </div>
      </div>
    `;
  }).join('');
}

window.toggleBookSuperIndico = async function (bookId) {
  const book = appState.books.find((b) => b.id === bookId);
  if (!book) return;
  book.superIndico = !Boolean(book.superIndico);
  commitWorkingStateToOwnerAccount();
  renderAll();
  showToast(
    book.superIndico ? `🏆 "${book.title}" recebeu o selo Super Indico!` : `Selo Super Indico removido de "${book.title}".`,
    book.superIndico ? '🏆' : 'ℹ️'
  );
  await syncProfileInBackground();
};

window.quickChangeShelf = async function (bookId, newShelf) {
  const book = appState.books.find((b) => b.id === bookId);
  if (!book) return;
  book.shelf = newShelf;
  if (newShelf === 'read' && !book.rating) book.rating = 5;
  if (newShelf === 'read') book.progress = 100;
  commitWorkingStateToOwnerAccount();
  renderAll();
  showToast(`"${book.title}" movido para ${getShelfMeta(newShelf).label}.`, '📚');
  await syncBookInBackground(book);
};

window.editBook = function (bookId) {
  const book = appState.books.find((b) => b.id === bookId);
  if (!book) return;

  switchAdminTab('add');
  document.getElementById('book-id').value = book.id;
  document.getElementById('book-isbn').value = book.isbn || '';
  document.getElementById('book-title').value = book.title || '';
  document.getElementById('book-author').value = book.author || '';
  document.getElementById('book-cover').value = book.coverUrl || '';
  document.getElementById('book-shelf').value = book.shelf || 'read';
  document.getElementById('book-rating').value = String(book.rating ?? 5);
  document.getElementById('book-progress').value = String(book.progress ?? 50);
  document.getElementById('book-progress-value').textContent = `${book.progress ?? 50}%`;
  document.getElementById('book-synopsis').value = book.synopsis || '';
  document.getElementById('book-review').value = book.review || '';
  const tagEl = document.getElementById('book-tag');
  if (tagEl) tagEl.value = book.bookTag || '';
  const superEl = document.getElementById('book-super-indico');
  if (superEl) superEl.checked = Boolean(book.superIndico);

  document.getElementById('book-form-heading').textContent = `Editando: ${book.title}`;
  document.getElementById('book-form-submit-label').textContent = 'Atualizar Livro';
  document.getElementById('btn-cancel-edit').classList.remove('hidden');

  formCoverLookupSeq++;
  renderFormCoverGallery([], '');
  updateCoverPreview(book.coverUrl || '');
  toggleBookShelfFields();
  document.getElementById('book-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
};

window.deleteBook = async function (bookId) {
  const book = appState.books.find((b) => b.id === bookId);
  if (!book) return;
  if (!window.confirm(`Remover "${book.title}" da sua estante?`)) return;

  appState.books = appState.books.filter((b) => b.id !== bookId);
  appState.comments = appState.comments.filter((c) => c.bookId !== bookId);
  commitWorkingStateToOwnerAccount();
  renderAll();
  showToast('Livro removido da estante.', '🗑️');
  await deleteBookInBackground(bookId);
};

/* ==========================================================================
   PAINEL ADMIN — ACERVO DA VIDA (CATÁLOGO POR GÊNERO + CSV)
   ========================================================================== */
function parseCsvRows(csvText) {
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

function parseLifeCatalogCsv(csvText) {
  const rows = parseCsvRows(csvText);
  const items = [];
  const seen = new Set();
  let skipped = 0;
  let colMap = null;

  for (const r of rows) {
    const joinedNorm = normalizeSearchText(r.join(' '));
    if (!joinedNorm) continue;
    if (joinedNorm.includes('catalogo organizado por genero')) break;

    const rNorm = r.map((c) => normalizeSearchText(c));
    const titleHeaderIdx = rNorm.findIndex((c) => c === 'titulo da obra' || c === 'titulo' || c === 'title');
    if (titleHeaderIdx !== -1) {
      colMap = {
        title: titleHeaderIdx,
        author: rNorm.findIndex((c) => c.startsWith('autor') || c === 'author'),
        genre: rNorm.findIndex((c) => c.startsWith('genero') || c === 'genre'),
        subgenre: rNorm.findIndex((c) => c.startsWith('subgenero') || c.includes('categoria')),
        year: rNorm.findIndex((c) => c.startsWith('ano') || c.includes('serie') || c.includes('observ'))
      };
      continue;
    }

    if (joinedNorm.includes('catalogo completo') || joinedNorm.includes('lista detalhada')) {
      continue;
    }

    let title = '';
    let author = '';
    let genre = '';
    let subgenre = '';
    let year = '';

    if (colMap) {
      title = r[colMap.title] || '';
      author = colMap.author !== -1 ? (r[colMap.author] || '') : '';
      genre = colMap.genre !== -1 ? (r[colMap.genre] || '') : '';
      subgenre = colMap.subgenre !== -1 ? (r[colMap.subgenre] || '') : '';
      year = colMap.year !== -1 ? (r[colMap.year] || '') : '';
    } else if (r.length >= 4 && /^\d+$/.test(r[0])) {
      title = r[1] || '';
      author = r[2] || '';
      genre = r[3] || '';
      subgenre = r[4] || '';
      year = r[5] || '';
    } else if (r.length >= 2) {
      title = r[0] || '';
      author = r[1] || '';
      genre = r[2] || 'Geral';
      subgenre = r[3] || '';
      year = r[4] || '';
    }

    const clean = sanitizeLifeCatalogItem({ title, author, genre, subgenre, year });
    if (!clean) {
      skipped++;
      continue;
    }
    const secErr = findProhibitedContentReason(`${clean.title} ${clean.author} ${clean.genre} ${clean.subgenre}`);
    if (secErr) {
      skipped++;
      continue;
    }

    const key = `${normalizeSearchText(clean.title)}|${normalizeSearchText(clean.author)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(clean);
  }

  return { items: sanitizeLifeCatalog(items), skipped };
}

function renderAdminLifeCatalog(filterTerm) {
  const listEl = document.getElementById('admin-life-list');
  const countEl = document.getElementById('admin-life-count');
  const lifeCatalog = Array.isArray(appState?.profile?.lifeCatalog) ? appState.profile.lifeCatalog : [];
  if (countEl) countEl.textContent = String(lifeCatalog.length);
  if (!listEl) return;

  const searchInput = document.getElementById('admin-life-search');
  const qNorm = normalizeSearchText(filterTerm !== undefined ? filterTerm : (searchInput ? searchInput.value : ''));

  const indexed = lifeCatalog
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !qNorm || getLifeCatalogSearchableText(item).includes(qNorm));

  if (indexed.length === 0) {
    listEl.innerHTML = '<p class="py-6 text-center text-sm text-stone-400">Nenhuma obra no Acervo da Vida ainda. Importe uma planilha CSV ou adicione acima.</p>';
    return;
  }

  const visible = indexed.slice(0, 50);
  const extraNotice = indexed.length > visible.length
    ? `<p class="pt-3 text-center text-xs text-stone-400">Exibindo ${visible.length} de ${indexed.length} obras. Use a busca acima para localizar um título específico.</p>`
    : '';

  listEl.innerHTML = visible.map(({ item, index }) => {
    const coverSrc = item.coverUrl || buildFallbackCoverDataUri(item.title, item.author);
    return `
    <div class="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
      <div class="flex items-center gap-3 min-w-0">
        <div class="w-9 shrink-0 aspect-[2/3] rounded-md overflow-hidden bg-stone-100 dark:bg-stone-800 shadow-2xs">
          <img src="${escapeHtml(coverSrc)}" alt="Capa de ${escapeHtml(item.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer"
            data-cover-title="${escapeHtml(item.title)}" data-cover-author="${escapeHtml(item.author)}"
            onerror="handleLifeCoverError(this)" class="w-full h-full object-cover" />
        </div>
        <div class="min-w-0">
          <p class="font-bold text-sm text-stone-900 dark:text-white truncate">${escapeHtml(item.title)}</p>
          <p class="text-xs text-stone-500 dark:text-stone-400 truncate">
            ${escapeHtml(item.author)} • <span class="text-amber-700 dark:text-amber-400 font-semibold">${escapeHtml(item.genre)}</span>${item.subgenre ? ` • ${escapeHtml(item.subgenre)}` : ''}${item.year ? ` (${escapeHtml(item.year)})` : ''}
          </p>
        </div>
      </div>
      <button type="button" onclick="removeLifeBook(${index})"
        class="shrink-0 self-start sm:self-auto px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/50 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 text-xs font-semibold transition">
        Remover
      </button>
    </div>
  `;
  }).join('') + extraNotice;
}

window.handleImportLifeCatalogCsv = function (event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  if (!authSession) {
    openAuthModal('login');
    return;
  }

  const reader = new FileReader();
  reader.onload = async function (evt) {
    const csvText = String(evt?.target?.result || '');
    const { items } = parseLifeCatalogCsv(csvText);
    if (items.length === 0) {
      showToast('Nenhuma obra válida encontrada no CSV.', '⚠️');
      event.target.value = '';
      return;
    }

    const current = Array.isArray(appState.profile?.lifeCatalog) ? appState.profile.lifeCatalog : [];
    const merged = sanitizeLifeCatalog([...current, ...items]);
    appState.profile = sanitizeProfile({
      ...appState.profile,
      lifeCatalog: merged,
      lifeCatalogCustomized: true
    });
    commitWorkingStateToOwnerAccount();
    renderAll();
    showToast(`${items.length} obras importadas para o Acervo da Vida (${merged.length} no total)!`, '🏛️');
    event.target.value = '';
    await syncProfileInBackground();
  };
  reader.readAsText(file, 'utf-8');
};

window.handleAddLifeBook = async function (event) {
  event.preventDefault();
  if (!authSession) {
    openAuthModal('login');
    return;
  }
  const title = document.getElementById('life-title')?.value.trim() || '';
  const author = document.getElementById('life-author')?.value.trim() || '';
  const genre = document.getElementById('life-genre')?.value.trim() || 'Geral';
  const subgenre = document.getElementById('life-subgenre')?.value.trim() || '';
  const year = document.getElementById('life-year')?.value.trim() || '';
  if (!title || !author) return;

  const errMsg = findProhibitedContentReason(`${title} ${author} ${genre} ${subgenre}`);
  if (errMsg) {
    showToast(errMsg, '🛡️');
    return;
  }

  const current = Array.isArray(appState.profile?.lifeCatalog) ? appState.profile.lifeCatalog : [];
  const next = sanitizeLifeCatalog([{ title, author, genre, subgenre, year }, ...current]);
  appState.profile = sanitizeProfile({
    ...appState.profile,
    lifeCatalog: next,
    lifeCatalogCustomized: true
  });

  commitWorkingStateToOwnerAccount();
  document.getElementById('life-add-form')?.reset();
  renderAll();
  showToast(`"${title}" adicionado ao Acervo da Vida!`, '🏛️');
  await syncProfileInBackground();
};

window.removeLifeBook = async function (index) {
  const current = Array.isArray(appState.profile?.lifeCatalog) ? [...appState.profile.lifeCatalog] : [];
  if (index < 0 || index >= current.length) return;
  const removed = current[index];
  current.splice(index, 1);

  appState.profile = sanitizeProfile({
    ...appState.profile,
    lifeCatalog: current,
    lifeCatalogCustomized: true
  });
  commitWorkingStateToOwnerAccount();
  renderAll();
  showToast(`"${removed.title}" removido do Acervo da Vida.`, '🗑️');
  await syncProfileInBackground();
};

window.clearLifeCatalog = async function () {
  if (!window.confirm('Remover todas as obras do seu Acervo da Vida?')) return;
  appState.profile = sanitizeProfile({
    ...appState.profile,
    lifeCatalog: [],
    lifeCatalogCustomized: true
  });
  commitWorkingStateToOwnerAccount();
  renderAll();
  showToast('Acervo da Vida limpo.', '🗑️');
  await syncProfileInBackground();
};

window.exportLifeCatalogCsv = function () {
  const lifeCatalog = Array.isArray(appState.profile?.lifeCatalog) ? appState.profile.lifeCatalog : [];
  if (lifeCatalog.length === 0) {
    showToast('Seu Acervo da Vida está vazio.', 'ℹ️');
    return;
  }
  const csvEsc = (v) => `"${String(v || '').replace(/"/g, '""')}"`;
  const lines = ['Nº,Título da Obra,Autor / Autora,Gênero Literário,Subgênero / Categoria,Ano / Série / Observações'];
  lifeCatalog.forEach((b, i) => {
    lines.push([i + 1, csvEsc(b.title), csvEsc(b.author), csvEsc(b.genre), csvEsc(b.subgenre), csvEsc(b.year)].join(','));
  });
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `acervo-da-vida-${getCleanUsername()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Planilha CSV exportada!', '📥');
};

/* ==========================================================================
   PAINEL ADMIN — SUB-ABA 3: PERFIL & CLUBES
   ========================================================================== */
function populateAdminProfileForm() {
  const nameEl = document.getElementById('cfg-name');
  if (!nameEl) return;
  const p = appState.profile;
  nameEl.value = p.name || '';
  document.getElementById('cfg-username').value = getCleanUsername();
  document.getElementById('cfg-bio').value = p.bio || '';
  document.getElementById('cfg-avatar').value = p.avatarUrl || '';
  document.getElementById('cfg-instagram').value = p.instagramUrl || '';
  const cfgSetupEl = document.getElementById('cfg-reading-setup');
  if (cfgSetupEl) cfgSetupEl.value = sanitizeReadingSetupKey(p.readingSetup || '');
  const cfgCommentsDisabledEl = document.getElementById('cfg-comments-disabled');
  if (cfgCommentsDisabledEl) cfgCommentsDisabledEl.checked = Boolean(p.commentsDisabled);
  updateProfileAvatarPreview(p.avatarUrl || '');
  renderAdminBlockedUsers();
}

window.updateProfileAvatarPreview = function (url) {
  const img = document.getElementById('cfg-avatar-preview');
  if (!img) return;
  const cleanUrl = safeUrl(url, '');
  const displayName = document.getElementById('cfg-name')?.value || appState?.profile?.name || 'Perfil';
  const displayUsername = document.getElementById('cfg-username')?.value || appState?.profile?.username || '';
  img.dataset.fallbackApplied = '';
  img.onerror = function () {
    handleAvatarError(this, displayName, displayUsername);
  };
  img.src = cleanUrl || buildCreativeAvatarDataUri(displayName, displayUsername);
};

window.handleAvatarFileUpload = function (event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  if (!String(file.type || '').startsWith('image/')) {
    showToast('Escolha um arquivo de imagem válido (JPG, PNG ou WebP).', '⚠️');
    return;
  }

  const reader = new FileReader();
  reader.onload = function (loadEvt) {
    const dataSrc = String(loadEvt?.target?.result || '');
    if (!dataSrc) return;
    const tempImg = new Image();
    tempImg.onload = function () {
      try {
        const size = 160;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        const minSide = Math.min(tempImg.width, tempImg.height) || 1;
        const sx = (tempImg.width - minSide) / 2;
        const sy = (tempImg.height - minSide) / 2;
        ctx.drawImage(tempImg, sx, sy, minSide, minSide, 0, 0, size, size);
        const compressedUri = canvas.toDataURL('image/jpeg', 0.82);
        const cfgAvatar = document.getElementById('cfg-avatar');
        if (cfgAvatar) cfgAvatar.value = compressedUri;
        updateProfileAvatarPreview(compressedUri);
        showToast('Foto carregada! Clique em "Salvar Perfil" para aplicar.', '📷');
      } catch (err) {
        showToast(`Não foi possível processar a imagem: ${err.message}`, '❌');
      }
      event.target.value = '';
    };
    tempImg.onerror = function () {
      showToast('Erro ao carregar a imagem selecionada.', '❌');
      event.target.value = '';
    };
    tempImg.src = dataSrc;
  };
  reader.readAsDataURL(file);
};

window.handleSaveProfile = async function (event) {
  event.preventDefault();
  if (!authSession) {
    openAuthModal('login');
    return;
  }

  const name = document.getElementById('cfg-name').value.trim();
  const username = normalizeUsername(document.getElementById('cfg-username').value);
  if (!name || !username || username.length < 2) {
    showToast('Informe um nome e um @username válido (mínimo 2 caracteres).', '⚠️');
    return;
  }

  const rawBio = document.getElementById('cfg-bio').value.trim();
  const rawInstagram = document.getElementById('cfg-instagram').value.trim();
  const profileSecurityErr =
    findProhibitedContentReason(name, { blockAnyUrl: true }) ||
    findProhibitedContentReason(rawBio);
  if (profileSecurityErr) {
    showToast(profileSecurityErr, '🛡️');
    return;
  }
  const cleanIgProfile = rawInstagram ? safeInstagramUrl(rawInstagram) : '';
  if (rawInstagram && !cleanIgProfile) {
    showToast('Informe apenas seu @usuário ou link oficial do Instagram (instagram.com).', '🛡️');
    return;
  }

  // Verifica unicidade de @username
  if (isSupabaseConfigured()) {
    try {
      const existing = await fetchPublicProfiles(`username=eq.${encodeURIComponent(username)}&limit=5`);
      if (Array.isArray(existing) && existing.some((row) => row.id !== authSession.userId)) {
        showToast('Esse @username já está sendo usado por outra pessoa.', '⚠️');
        return;
      }
    } catch (err) {
      console.warn('Falha ao validar username no Supabase:', err);
    }
  } else {
    const conflict = (appState.accounts || []).find(
      (a) => a.userId !== authSession.userId && normalizeUsername(a.profile?.username) === username
    );
    if (conflict) {
      showToast('Esse @username já está sendo usado por outra conta local.', '⚠️');
      return;
    }
  }

  const updatedProfile = sanitizeProfile({
    name,
    username,
    bio: document.getElementById('cfg-bio').value.trim(),
    avatarUrl: document.getElementById('cfg-avatar').value.trim(),
    instagramUrl: document.getElementById('cfg-instagram').value.trim(),
    readingSetup: document.getElementById('cfg-reading-setup')?.value || '',
    following: appState.profile?.following || [],
    blockedUsers: appState.profile?.blockedUsers || [],
    commentsDisabled: Boolean(document.getElementById('cfg-comments-disabled')?.checked),
    lifeCatalog: appState.profile?.lifeCatalog || [],
    lifeCatalogCustomized: Boolean(appState.profile?.lifeCatalogCustomized),
    readingClub: appState.profile?.readingClub || null
  });

  // Se estiver editando a conta padrão (@leitoracriativa) com outro @username, preserva o perfil padrão e cria um novo separado
  const isEditingDemoWithNewUsername =
    (authSession.userId === DEMO_USER_ID || (!isSupabaseConfigured() && normalizeUsername(authSession.username) === 'leitoracriativa')) &&
    username !== 'leitoracriativa';

  if (isEditingDemoWithNewUsername) {
    const demoSeed = createDemoAccount();
    const demoBookIds = new Set(demoSeed.books.map((b) => b.id));
    const customBooks = (appState.books || []).filter((b) => !demoBookIds.has(b.id));

    // Restaura/preserva @leitoracriativa intacto na lista de contas
    const demoIdx = (appState.accounts || []).findIndex(
      (a) => a.userId === DEMO_USER_ID || normalizeUsername(a.profile?.username) === 'leitoracriativa'
    );
    if (demoIdx !== -1) {
      appState.accounts[demoIdx] = demoSeed;
    } else {
      appState.accounts.unshift(demoSeed);
    }

    const newAccount = {
      userId: generateId('usr'),
      email: `${username}@local.estante`,
      password: '',
      passwordHash: DEMO_PASSWORD_HASH,
      profile: updatedProfile,
      clubs: [],
      books: customBooks
    };
    appState.accounts.unshift(newAccount);
    setAuthSession({
      userId: newAccount.userId,
      email: newAccount.email,
      username,
      accessToken: null,
      refreshToken: null,
      mode: isSupabaseConfigured() ? 'supabase' : 'local'
    });
    loadAccountIntoWorkingState(newAccount);
    saveState();
    updateAuthHeaderUI();
    renderAll();
    if (isSupabaseConfigured()) {
      void syncAccountsToSupabase([newAccount], []).catch(() => {});
    }
    showToast(`Novo perfil @${username} criado mantendo @leitoracriativa ativo!`, '🎉');
    return;
  }

  appState.profile = updatedProfile;

  setAuthSession({
    ...authSession,
    username
  });
  commitWorkingStateToOwnerAccount();
  updateAuthHeaderUI();
  renderAll();
  showToast('Perfil atualizado com sucesso!', '✅');
  await syncProfileInBackground();
};

function populateAdminReadingClubForm() {
  const enabledEl = document.getElementById('club-cfg-enabled');
  if (!enabledEl) return;

  const club = appState?.profile?.readingClub || createDefaultReadingClub();
  const freeTier = club.freeTier || {};
  const paidTier = club.paidTier || {};

  enabledEl.checked = Boolean(club.enabled);
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val ?? '';
  };

  setVal('club-cfg-name', club.name || '');
  setVal('club-cfg-tagline', club.tagline || '');
  setVal('club-cfg-badge', club.badge || '');
  setVal('club-cfg-meeting', club.nextMeeting || '');

  setVal('club-free-title', freeTier.title || 'Aberto (Vitrine)');
  setVal('club-free-price', freeTier.priceLabel || 'Grátis');
  setVal('club-free-perks', (freeTier.perks || []).join('\n'));
  setVal('club-free-cta-label', freeTier.ctaLabel || 'Acompanhar Grátis');
  setVal('club-free-cta-url', freeTier.ctaUrl || '');

  setVal('club-paid-title', paidTier.title || 'Membro do Clube');
  setVal('club-paid-price', paidTier.priceLabel || 'R$ 19,90/mês');
  setVal('club-paid-perks', (paidTier.perks || []).join('\n'));
  setVal('club-paid-cta-label', paidTier.ctaLabel || 'Quero ser Membro');
  setVal('club-paid-cta-url', paidTier.ctaUrl || '');
}

window.handleSaveReadingClub = async function (event) {
  if (event && typeof event.preventDefault === 'function') event.preventDefault();
  if (!authSession) {
    openAuthModal('login');
    return;
  }

  const getVal = (id) => String(document.getElementById(id)?.value || '').trim();
  const enabled = Boolean(document.getElementById('club-cfg-enabled')?.checked);
  const name = getVal('club-cfg-name') || 'Clube de Leitura';
  const tagline = getVal('club-cfg-tagline');
  const badge = getVal('club-cfg-badge');
  const nextMeeting = getVal('club-cfg-meeting');

  const freeTitle = getVal('club-free-title') || 'Aberto (Vitrine)';
  const freePrice = getVal('club-free-price') || 'Grátis';
  const freePerksRaw = getVal('club-free-perks');
  const freeCtaLabel = getVal('club-free-cta-label') || 'Acompanhar Grátis';
  const freeRawUrl = getVal('club-free-cta-url');

  const paidTitle = getVal('club-paid-title') || 'Membro do Clube';
  const paidPrice = getVal('club-paid-price') || 'R$ 19,90/mês';
  const paidPerksRaw = getVal('club-paid-perks');
  const paidCtaLabel = getVal('club-paid-cta-label') || 'Quero ser Membro';
  const paidRawUrl = getVal('club-paid-cta-url');

  const textFields = [name, tagline, badge, nextMeeting, freeTitle, freePrice, freePerksRaw, freeCtaLabel, paidTitle, paidPrice, paidPerksRaw, paidCtaLabel];
  for (const fieldVal of textFields) {
    const err = findProhibitedContentReason(fieldVal);
    if (err) {
      showToast(err, '🛡️');
      return;
    }
  }

  const freeSafeUrl = freeRawUrl ? safeClubCheckoutUrl(freeRawUrl) : '';
  if (freeRawUrl && !freeSafeUrl) {
    showToast('Link da Modalidade 1 inválido ou não permitido. Use plataformas oficiais (WhatsApp, Instagram, Apoia.se, Forms, etc.).', '🛡️');
    return;
  }

  const paidSafeUrl = paidRawUrl ? safeClubCheckoutUrl(paidRawUrl) : '';
  if (paidRawUrl && !paidSafeUrl) {
    showToast('Link de pagamento não permitido. Use Apoia.se, Catarse, Kiwify, Hotmart, Stripe, Mercado Pago, Sympla, WhatsApp ou Forms.', '🛡️');
    return;
  }

  const updatedClub = sanitizeReadingClub({
    enabled,
    customized: true,
    name,
    tagline,
    badge,
    nextMeeting,
    freeTier: {
      title: freeTitle,
      priceLabel: freePrice,
      perks: freePerksRaw.split(/\r?\n/),
      ctaLabel: freeCtaLabel,
      ctaUrl: freeSafeUrl
    },
    paidTier: {
      title: paidTitle,
      priceLabel: paidPrice,
      perks: paidPerksRaw.split(/\r?\n/),
      ctaLabel: paidCtaLabel,
      ctaUrl: paidSafeUrl
    }
  }, appState.profile?.username);

  appState.profile = sanitizeProfile({
    ...appState.profile,
    readingClub: updatedClub
  });

  commitWorkingStateToOwnerAccount();
  renderAll();
  showToast(enabled ? 'Clube de Leitura ativado e salvo na sua estante!' : 'Configurações do Clube de Leitura salvas!', '🤝');
  await syncProfileInBackground();
};

function renderAdminClubs() {
  const container = document.getElementById('admin-clubs-list');
  if (!container) return;
  const clubs = appState.clubs || [];

  if (clubs.length === 0) {
    container.innerHTML = '<p class="text-xs text-stone-400 italic">Nenhum clube cadastrado ainda.</p>';
    return;
  }

  container.innerHTML = clubs.map((club) => `
    <div class="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-paper-100 dark:bg-stone-800 border border-paper-200 dark:border-stone-700 text-xs sm:text-sm">
      <span>${escapeHtml(club.emoji || '📚')}</span>
      <span class="font-semibold">${escapeHtml(club.name)}</span>
      ${club.meta ? `<span class="text-xs text-stone-500 dark:text-stone-400">(${escapeHtml(club.meta)})</span>` : ''}
      <button type="button" onclick="removeClub('${escapeHtml(club.id)}')" title="Remover clube"
        class="ml-1 text-stone-400 hover:text-rose-600 transition font-bold px-1">
        ×
      </button>
    </div>
  `).join('');
}

window.handleAddClub = async function (event) {
  event.preventDefault();
  const emoji = document.getElementById('club-emoji').value.trim() || '📚';
  const name = document.getElementById('club-name').value.trim();
  const rawMeta = document.getElementById('club-tag').value.trim();
  if (!name) return;

  const clubErr =
    findProhibitedContentReason(name, { blockAnyUrl: true }) ||
    findProhibitedContentReason(rawMeta);
  if (clubErr) {
    showToast(clubErr, '🛡️');
    return;
  }

  let meta = rawMeta;
  if (rawMeta && looksLikeUrlText(rawMeta)) {
    const allowedLink = safeClubLinkUrl(rawMeta);
    if (!allowedLink) {
      showToast('Link não permitido em clubes. Use Instagram, Skoob, Goodreads, YouTube, Spotify, WhatsApp/Discord ou apenas texto.', '🛡️');
      return;
    }
    meta = allowedLink;
  }

  appState.clubs.push({
    id: generateId('club'),
    emoji,
    name,
    meta
  });

  commitWorkingStateToOwnerAccount();
  document.getElementById('club-name').value = '';
  document.getElementById('club-tag').value = '';
  renderAll();
  showToast(`Clube "${name}" adicionado!`, '🏅');
  await syncProfileInBackground();
};

window.removeClub = async function (clubId) {
  appState.clubs = (appState.clubs || []).filter((c) => c.id !== clubId);
  commitWorkingStateToOwnerAccount();
  renderAll();
  showToast('Clube removido.', '🗑️');
  await syncProfileInBackground();
};

/* ==========================================================================
   BACKUP JSON & RESTAURAÇÃO DE DADOS DE EXEMPLO
   ========================================================================== */
window.exportBackupJson = function () {
  const safeAccounts = (appState.accounts || []).map((acc) => ({
    ...acc,
    password: ''
  }));
  const payload = JSON.stringify({ ...appState, accounts: safeAccounts }, null, 2);
  const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `backup-na-minha-estante-${getCleanUsername()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Backup JSON exportado!', '💾');
};

window.importBackupJson = function (event) {
  const file = event.target.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (e) {
    try {
      const parsed = JSON.parse(String(e.target.result || '{}'));
      if (!parsed.profile && !Array.isArray(parsed.accounts)) {
        throw new Error('Formato inválido de backup.');
      }
      const seed = createSeedState();

      if (Array.isArray(parsed.accounts) && parsed.accounts.length > 0) {
        const accounts = parsed.accounts.map((acc) => {
          const unpacked = unpackClubsAndAccountMeta(acc.clubs || []);
          return {
            userId: acc.userId || generateId('usr'),
            email: acc.email || '',
            password: acc.passwordHash ? '' : (acc.password || ''),
            passwordHash: acc.passwordHash || unpacked.passwordHash || '',
            profile: sanitizeProfile(acc.profile, {
              following: unpacked.following,
              readingSetup: unpacked.readingSetup,
              blockedUsers: unpacked.blockedUsers,
              commentsDisabled: unpacked.commentsDisabled,
              lifeCatalog: unpacked.lifeCatalog,
              lifeCatalogCustomized: unpacked.lifeCatalogCustomized,
              readingClub: unpacked.readingClub
            }),
            clubs: unpacked.clubs,
            books: Array.isArray(acc.books) ? acc.books.map(sanitizeBook) : []
          };
        });
        const activeAcc = accounts[0];
        appState = {
          accounts,
          activePublicUsername: activeAcc.profile.username,
          profile: { ...activeAcc.profile },
          clubs: activeAcc.clubs.map((c) => ({ ...c })),
          books: activeAcc.books.map((b) => sanitizeBook(b)),
          comments: Array.isArray(parsed.comments) ? parsed.comments : [],
          supabase: parsed.supabase || appState.supabase
        };
      } else {
        if (!Array.isArray(parsed.books)) {
          throw new Error('Formato inválido de backup.');
        }
        const importedProfile = sanitizeProfile(parsed.profile, seed.profile);
        const importedBooks = parsed.books.map(sanitizeBook);
        const importedClubs = Array.isArray(parsed.clubs) ? parsed.clubs : [];
        const importedAcc = {
          userId: authSession?.userId || DEMO_USER_ID,
          email: authSession?.email || 'demo@naminhaestante.app',
          password: '',
          profile: importedProfile,
          clubs: importedClubs,
          books: importedBooks
        };
        appState = {
          accounts: [importedAcc],
          activePublicUsername: importedProfile.username,
          profile: { ...importedProfile },
          clubs: importedClubs,
          books: importedBooks,
          comments: Array.isArray(parsed.comments) ? parsed.comments : [],
          supabase: parsed.supabase || appState.supabase
        };
      }

      saveState();
      renderAll();
      showToast('Backup importado com sucesso!', '✅');
    } catch (err) {
      showToast(`Erro ao importar JSON: ${err.message}`, '❌');
    }
    event.target.value = '';
  };
  reader.readAsText(file);
};

window.restoreDemoData = function () {
  if (!window.confirm('Restaurar os livros e perfil de demonstração? Isso substituirá seus dados locais atuais.')) {
    return;
  }
  const currentSb = appState.supabase;
  appState = createSeedState();
  appState.supabase = currentSb;
  saveState();
  if (authSession?.mode === 'local') {
    const demo = createDemoAccount();
    setAuthSession({
      userId: demo.userId,
      email: demo.email,
      username: demo.profile.username,
      accessToken: null,
      refreshToken: null,
      mode: 'local'
    });
  }
  updateAuthHeaderUI();
  renderAll();
  void healAllShelfCoversInBackground();
  showToast('Dados de demonstração restaurados!', '✨');
};

/* ==========================================================================
   HIDRATAÇÃO SSR & INICIALIZAÇÃO
   ========================================================================== */
function hydrateFromSsrData() {
  const ssr = window.__NME_SSR_DATA__;
  if (!ssr || !ssr.profile || !ssr.profile.username) return '';

  const unpacked = unpackClubsAndAccountMeta(ssr.profile.clubs);
  const rawBooks = Array.isArray(ssr.books) ? ssr.books.map(fromDbBook).map(sanitizeBook) : [];
  const hydratedBooks = applySuperIndicoFlagToBooks(rawBooks, unpacked.superIndicoIds, unpacked.bookTags);
  const hydratedProfile = sanitizeProfile({
    name: ssr.profile.name,
    username: ssr.profile.username,
    bio: ssr.profile.bio,
    avatarUrl: ssr.profile.avatar_url,
    instagramUrl: ssr.profile.instagram_url,
    readingSetup: unpacked.readingSetup,
    following: unpacked.following,
    blockedUsers: unpacked.blockedUsers,
    commentsDisabled: unpacked.commentsDisabled,
    lifeCatalog: unpacked.lifeCatalog,
    lifeCatalogCustomized: unpacked.lifeCatalogCustomized,
    readingClub: unpacked.readingClub
  });

  const hydratedAcc = {
    userId: ssr.profile.id,
    email: ssr.profile.email || '',
    password: '',
    passwordHash: unpacked.passwordHash || '',
    profile: hydratedProfile,
    clubs: unpacked.clubs || [],
    books: hydratedBooks
  };

  const idx = (appState.accounts || []).findIndex(
    (a) => a.userId === hydratedAcc.userId || normalizeUsername(a.profile?.username) === hydratedProfile.username
  );
  if (idx !== -1) {
    appState.accounts[idx] = hydratedAcc;
  } else {
    appState.accounts.unshift(hydratedAcc);
  }

  if (Array.isArray(ssr.comments) && ssr.comments.length > 0) {
    const loadedComments = ssr.comments.map(fromDbComment);
    const ids = new Set(loadedComments.map((c) => c.id));
    const localOnly = (appState.comments || []).filter((c) => !ids.has(c.id));
    appState.comments = [...loadedComments, ...localOnly];
  }

  loadAccountIntoWorkingState(hydratedAcc);
  return hydratedProfile.username;
}

function renderAll() {
  updateSupabaseBadges();
  updateAuthHeaderUI();
  if (document.getElementById('reading-books-container')) {
    renderPublicShelf();
  } else {
    renderDigitalReadingHubLinks();
    updateStructuredDataJsonLd();
  }
  if (document.getElementById('admin-catalog-list')) renderAdminCatalog();
  if (document.getElementById('admin-life-list')) renderAdminLifeCatalog();
  if (document.getElementById('club-cfg-enabled')) populateAdminReadingClubForm();
  if (document.getElementById('cfg-name')) populateAdminProfileForm();
  if (document.getElementById('admin-clubs-list')) renderAdminClubs();
  if (document.getElementById('admin-blocked-users-list')) renderAdminBlockedUsers();
  refreshIcons();
}

async function initApp() {
  const onDashboard = isDashboardPage();
  if (!document.getElementById('view-public') && !document.getElementById('view-admin')) return;
  initTheme();
  authSession = loadAuthSession();
  appState = loadState();
  toggleBookShelfFields();

  const ssrUsername = !onDashboard ? hydrateFromSsrData() : '';
  const requestedUser = getRequestedUsernameFromUrl() || ssrUsername;

  if (!onDashboard) {
    await ensureEditorialVitrinesLoaded();
  }

  if (requestedUser && !onDashboard && !ssrUsername) {
    const cleanReq = normalizeUsername(requestedUser);
    const localAcc = findLocalAccountByUsername(cleanReq) || getOrCreatePresetShowcaseAccount(cleanReq);
    if (localAcc && (!isSupabaseConfigured() || isEditorialVitrine(localAcc) || Boolean(PRESET_LIFE_CATALOG_FILES[cleanReq]))) {
      loadAccountIntoWorkingState(localAcc);
    }
  } else if (!requestedUser && !onDashboard && !ssrUsername) {
    const activeAcc = findLocalAccountByUsername(appState.activePublicUsername);
    const vitrineAtual = findLocalAccountByUsername('vitrine_atual');
    if (vitrineAtual && (!activeAcc || isDemoAccount(activeAcc) || ((activeAcc.books || []).length === 0 && !isEditorialVitrine(activeAcc)))) {
      loadAccountIntoWorkingState(vitrineAtual);
    }
  }

  await handleOAuthCallbackFromUrl();
  renderAll();

  if (onDashboard) {
    if (authSession?.userId) {
      switchMainView('admin');
      switchAdminTab('add');
    } else {
      updateDashboardAuthGateUI();
      updateAuthHeaderUI();
    }
    if (isSupabaseConfigured()) {
      await pullFromSupabase({ silent: true, targetUsername: authSession?.username || null });
      if (authSession?.userId) {
        const ownAcc = findLocalAccountById(authSession.userId);
        if (ownAcc) {
          loadAccountIntoWorkingState(ownAcc);
          saveState();
          renderAll();
        }
      }
    }
  } else {
    if (window.location.hash === '#/admin') {
      window.location.href = getDashboardUrl();
      return;
    }
    if (requestedUser && !findLocalAccountByUsername(requestedUser)) {
      const presetAcc = getOrCreatePresetShowcaseAccount(requestedUser);
      if (presetAcc) loadAccountIntoWorkingState(presetAcc);
    }
    switchMainView('public');
    if (isSupabaseConfigured()) {
      await pullFromSupabase({ silent: true, targetUsername: requestedUser || null });
    }
  }

  void healAllShelfCoversInBackground();
}

window.addEventListener('hashchange', async () => {
  if (window.location.hash.includes('access_token=')) {
    await handleOAuthCallbackFromUrl();
    return;
  }
  if (window.location.hash === '#/admin') {
    switchMainView('admin');
    return;
  }
  if (isDashboardPage()) return;
  const requested = getRequestedUsernameFromUrl();
  if (requested) {
    await loadPublicShelfByUsername(requested);
    switchMainView('public');
  }
});

window.addEventListener('popstate', async () => {
  if (isDashboardPage()) return;
  const requested = getRequestedUsernameFromUrl();
  if (requested) {
    await loadPublicShelfByUsername(requested);
    switchMainView('public');
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeBookModal();
    closeQrModal();
    closeAuthModal();
  }
});

document.addEventListener('DOMContentLoaded', initApp);
