-- =============================================================================
-- Na Minha Estante — Políticas RLS Estritas para Produção (Supabase Auth)
-- Execute este script no SQL Editor do Supabase quando quiser restringir gravações
-- exclusivamente para usuários autenticados pelo próprio Supabase Auth (incluindo Google).
-- =============================================================================

ALTER TABLE public.profile_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.books ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

-- Remove políticas permissivas antigas (se existirem)
DROP POLICY IF EXISTS "public_read_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "public_insert_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "public_update_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "owner_insert_profiles" ON public.profile_settings;
DROP POLICY IF EXISTS "owner_update_profiles" ON public.profile_settings;

DROP POLICY IF EXISTS "public_read_books" ON public.books;
DROP POLICY IF EXISTS "public_insert_books" ON public.books;
DROP POLICY IF EXISTS "public_update_books" ON public.books;
DROP POLICY IF EXISTS "public_delete_books" ON public.books;
DROP POLICY IF EXISTS "owner_insert_books" ON public.books;
DROP POLICY IF EXISTS "owner_update_books" ON public.books;
DROP POLICY IF EXISTS "owner_delete_books" ON public.books;

DROP POLICY IF EXISTS "public_read_comments" ON public.comments;
DROP POLICY IF EXISTS "public_insert_comments" ON public.comments;
DROP POLICY IF EXISTS "public_delete_comments" ON public.comments;
DROP POLICY IF EXISTS "anyone_insert_comments" ON public.comments;
DROP POLICY IF EXISTS "owner_delete_comments" ON public.comments;

-- 1) profile_settings: vitrine pública de leitura + escrita somente pelo dono (auth.uid() = id)
CREATE POLICY "public_read_profiles"
  ON public.profile_settings FOR SELECT
  USING (true);

CREATE POLICY "owner_insert_profiles"
  ON public.profile_settings FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid()::text = id::text);

CREATE POLICY "owner_update_profiles"
  ON public.profile_settings FOR UPDATE
  TO authenticated
  USING (auth.uid()::text = id::text)
  WITH CHECK (auth.uid()::text = id::text);

-- 2) books: vitrine pública de leitura + escrita somente pelo dono da estante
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

-- 3) comments: visitantes podem ler e comentar; exclusão permitida ao dono do livro ou autor autenticado
CREATE POLICY "public_read_comments"
  ON public.comments FOR SELECT
  USING (true);

CREATE POLICY "anyone_insert_comments"
  ON public.comments FOR INSERT
  WITH CHECK (true);

CREATE POLICY "owner_delete_comments"
  ON public.comments FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.books b
      WHERE b.id = comments.book_id
      AND b.user_id::text = auth.uid()::text
    )
    OR comments.author_user_id::text = auth.uid()::text
  );
