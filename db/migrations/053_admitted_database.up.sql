-- Which database the operator has cleared for use, and under which name and in which cluster. A copy brings these rows along but is another
-- database, so none of them fits it, and the service refuses to start on it until after-restore has written one for it. Nobody's content, and no organization's.
CREATE TABLE database_admissions (
  batch       text PRIMARY KEY CHECK (batch ~ '^adm_[0-9a-f]{24}$'),
  name        text NOT NULL,
  cluster     text NOT NULL,
  how         text NOT NULL CHECK (how IN ('new', 'in_use', 'restored', 'same')),
  admitted_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON database_admissions TO a2a_app;
