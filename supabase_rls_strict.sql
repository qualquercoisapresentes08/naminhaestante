-- =============================================================================
-- Na Minha Estante — Blindagem de Privacidade, LGPD e RLS Estrito (Produção)
-- Execute este script completo no SQL Editor do Supabase.
-- Ele fecha imediatamente a leitura pública de e-mails e hashes de senha,
-- cria a View sanitizada public_profiles e restringe escrita aos donos.
-- =============================================================================

ALTER TABLE public.profile_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.books ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

-- 1) Remove `passwordHash` do metadado JSONB `clubs` e sanitiza registros existentes
CREATE OR REPLACE FUNCTION public.strip_private_club_meta(raw_clubs jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_agg(
        CASE
          WHEN jsonb_typeof(elem) = 'object' AND elem->>'_meta' = 'nme_account_meta'
            THEN elem - 'passwordHash'
          ELSE elem
        END
      )
      FROM jsonb_array_elements(
        CASE
          WHEN raw_clubs IS NOT NULL AND jsonb_typeof(raw_clubs) = 'array' THEN raw_clubs
          ELSE '[]'::jsonb
        END
      ) AS elem
    ),
    '[]'::jsonb
  );
$$;

UPDATE public.profile_settings
SET clubs = public.strip_private_club_meta(clubs)
WHERE clubs::text LIKE '%passwordHash%';

-- 2) View pública sanitizada (NUNCA expõe email nem passwordHash)
DROP VIEW IF EXISTS public.public_profiles;
CREATE VIEW public.public_profiles AS
SELECT
  id,
  username,
  name,
  bio,
  avatar_url,
  instagram_url,
  public.strip_private_club_meta(clubs) AS clubs,
  updated_at
FROM public.profile_settings;

-- 3) Remove TODAS as políticas permissivas antigas
DROP POLICY IF EXISTS "Public read profile_settings" ON public.profile_settings;
DROP POLICY IF EXISTS "Community insert profile_settings" ON public.profile_settings;
DROP POLICY IF EXISTS "Community update profile_settings" ON public.profile_settings;
DROP POLICY IF EXISTS "Community delete profile_settings" ON public.profile_settings;
DROP POLICY IF EXISTS "public_read_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "public_insert_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "public_update_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "owner_select_own_profile" ON public.profile_settings;
DROP POLICY IF EXISTS "owner_insert_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "owner_update_profiles" ON public.profile_settings;

DROP POLICY IF EXISTS "Public read books" ON public.books;
DROP POLICY IF EXISTS "Community insert books" ON public.books;
DROP POLICY IF EXISTS "Community update books" ON public.books;
DROP POLICY IF EXISTS "Community delete books" ON public.books;
DROP POLICY IF EXISTS "public_read_books" ON public.books;
DROP POLICY IF EXISTS "public_insert_books" ON public.books;
DROP POLICY IF EXISTS "public_update_books" ON public.books;
DROP POLICY IF EXISTS "public_delete_books" ON public.books;
DROP POLICY IF EXISTS "owner_insert_books" ON public.books;
DROP POLICY IF EXISTS "owner_update_books" ON public.books;
DROP POLICY IF EXISTS "owner_delete_books" ON public.books;

DROP POLICY IF EXISTS "Public read comments" ON public.comments;
DROP POLICY IF EXISTS "Public insert comments" ON public.comments;
DROP POLICY IF EXISTS "Public delete comments" ON public.comments;
DROP POLICY IF EXISTS "public_read_comments" ON public.comments;
DROP POLICY IF EXISTS "public_insert_comments" ON public.comments;
DROP POLICY IF EXISTS "public_delete_comments" ON public.comments;
DROP POLICY IF EXISTS "anyone_insert_comments" ON public.comments;
DROP POLICY IF EXISTS "authenticated_insert_comments" ON public.comments;
DROP POLICY IF EXISTS "owner_delete_comments" ON public.comments;

-- 4) Permissões de tabela e View: anon NÃO lê profile_settings (onde mora o email)
REVOKE ALL ON TABLE public.profile_settings FROM anon;
REVOKE ALL ON TABLE public.books FROM anon;
REVOKE ALL ON TABLE public.comments FROM anon;

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT ON public.public_profiles TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.profile_settings TO authenticated;
GRANT SELECT ON TABLE public.books TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.books TO authenticated;
GRANT SELECT ON TABLE public.comments TO anon;
GRANT SELECT, INSERT, DELETE ON TABLE public.comments TO authenticated;

-- 5) Políticas RLS em profile_settings: leitura e gravação apenas para o próprio dono
CREATE POLICY "owner_select_own_profile"
  ON public.profile_settings FOR SELECT
  TO authenticated
  USING (auth.uid()::text = id::text);

CREATE POLICY "owner_insert_profiles"
  ON public.profile_settings FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid()::text = id::text);

CREATE POLICY "owner_update_profiles"
  ON public.profile_settings FOR UPDATE
  TO authenticated
  USING (auth.uid()::text = id::text)
  WITH CHECK (auth.uid()::text = id::text);

-- 6) Políticas RLS em books: leitura pública na vitrine; escrita somente pelo dono
CREATE POLICY "public_read_books"
  ON public.books FOR SELECT
  USING (true);

CREATE POLICY "owner_insert_books"
  ON public.books FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid()::text = user_id::text);

CREATE POLICY "owner_update_books"
  ON public.books FOR UPDATE
  TO authenticated
  USING (auth.uid()::text = user_id::text)
  WITH CHECK (auth.uid()::text = user_id::text);

CREATE POLICY "owner_delete_books"
  ON public.books FOR DELETE
  TO authenticated
  USING (auth.uid()::text = user_id::text);

-- 7) Políticas RLS em comments: leitura pública; envio apenas para usuário autenticado; exclusão apenas pelo dono do livro
CREATE POLICY "public_read_comments"
  ON public.comments FOR SELECT
  USING (true);

CREATE POLICY "authenticated_insert_comments"
  ON public.comments FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "owner_delete_comments"
  ON public.comments FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.books b
      WHERE b.id = comments.book_id
      AND b.user_id::text = auth.uid()::text
    )
  );

-- 8) Blindagem de domínio para Instagram no banco de dados (aceita vazio ou apenas instagram.com)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'profile_settings_instagram_url_check'
  ) THEN
    ALTER TABLE public.profile_settings
      ADD CONSTRAINT profile_settings_instagram_url_check
      CHECK (
        instagram_url IS NULL
        OR instagram_url = ''
        OR instagram_url ~* '^https?://(www\.)?instagram\.com/'
      ) NOT VALID;
  END IF;
END $$;

-- OPCIONAL: se desejar remover os perfis fictícios de demonstração do banco de produção, descomente e rode:
-- DELETE FROM public.profile_settings WHERE id LIKE 'demo_%';
