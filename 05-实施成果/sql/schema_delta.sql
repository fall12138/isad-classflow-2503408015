-- ============================================================
-- 05-实施成果 · 云端结构增量设计稿（PostgreSQL）
-- 对应：04-详细设计.md §1.2（新增表 DDL 与增量变更）
-- 状态：【仅设计留档，未在本期执行】
--   - 依据 D1 W4 / D4 C-01：不对线上生产库执行任何 DDL/DML；
--   - 现有三表字段依据 classflow-cloud.js:93-95、122-130、139、161-163、169；
--   - cf_answers.pseudo_id 只加可空列与普通索引（不加唯一约束），
--     重复作答由应用层按 D4 §4.4 标记，便于本地 mock 构造重复样本验证 FR-12。
-- ============================================================

-- (1) 课堂场次表：为「课堂」提供日期维度与状态；现有三表只有 room 维度
CREATE TABLE IF NOT EXISTS cf_classroom (
  id                   BIGSERIAL    PRIMARY KEY,
  room                 TEXT         NOT NULL,
  session_date         DATE         NOT NULL,
  title                TEXT,
  status               TEXT         NOT NULL DEFAULT 'open',
  teacher_code_hash    TEXT,                    -- Argon2id 哈希（D4 §4.3），严禁存明文
  join_code_hash       TEXT,                    -- 一次性课堂码哈希（可选）
  join_code_expires_at TIMESTAMPTZ,
  started_at           TIMESTAMPTZ  NOT NULL DEFAULT now(),
  ended_at             TIMESTAMPTZ,
  archived_at          TIMESTAMPTZ,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT cf_classroom_room_chk     CHECK (char_length(room) BETWEEN 1 AND 32),
  CONSTRAINT cf_classroom_status_chk   CHECK (status IN ('open', 'closed', 'archived')),
  CONSTRAINT cf_classroom_room_date_uq UNIQUE (room, session_date),
  CONSTRAINT cf_classroom_time_chk     CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE INDEX IF NOT EXISTS idx_cf_classroom_room_date
  ON cf_classroom (room, session_date DESC);
CREATE INDEX IF NOT EXISTS idx_cf_classroom_active
  ON cf_classroom (status) WHERE status <> 'archived';

-- (2) 教师操作审计表：归档提交/拒绝与教师敏感操作留痕、可追溯
CREATE TABLE IF NOT EXISTS cf_teacher_audit (
  id           BIGSERIAL   PRIMARY KEY,
  classroom_id BIGINT      REFERENCES cf_classroom(id) ON DELETE SET NULL,
  room         TEXT        NOT NULL,
  actor        TEXT        NOT NULL,           -- 脱敏后的操作者标识或自述昵称
  action       TEXT        NOT NULL,
  target       TEXT,                           -- 文件路径 / 题目 id / 弹幕 id
  result       TEXT        NOT NULL DEFAULT 'allow',
  reason       TEXT,
  request_id   TEXT,                           -- 幂等键：重试不重复记账
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT cf_teacher_audit_action_chk CHECK (action IN (
    'publish_question', 'withdraw_question', 'hide_danmaku',
    'archive_commit', 'archive_reject', 'identity_claim'
  )),
  CONSTRAINT cf_teacher_audit_result_chk CHECK (result IN ('allow', 'deny', 'error')),
  CONSTRAINT cf_teacher_audit_request_uq UNIQUE (request_id)
);

CREATE INDEX IF NOT EXISTS idx_cf_teacher_audit_classroom
  ON cf_teacher_audit (classroom_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cf_teacher_audit_action
  ON cf_teacher_audit (action, created_at DESC);

-- (3) 现有表增量（设计提案，本期不执行）：答卷增加匿名伪 ID 列
ALTER TABLE cf_answers ADD COLUMN IF NOT EXISTS pseudo_id TEXT;
CREATE INDEX IF NOT EXISTS idx_cf_answers_q_pseudo
  ON cf_answers (question_id, pseudo_id);

-- (4) 行级安全与客户端权限（角色名以平台实际为准）
ALTER TABLE cf_classroom     ENABLE ROW LEVEL SECURITY;
ALTER TABLE cf_teacher_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY cf_classroom_read ON cf_classroom
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY cf_classroom_no_client_write ON cf_classroom
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);
CREATE POLICY cf_teacher_audit_no_client ON cf_teacher_audit
  FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

-- 列级权限：不得以表级 SELECT 绕过（见 D4 §1.4）
REVOKE SELECT (answer_index, explanation) ON cf_questions FROM anon, authenticated;
