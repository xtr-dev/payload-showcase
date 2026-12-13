import { spawnSync } from 'child_process'
import fs from 'fs'
import { DatabaseSync } from 'node:sqlite'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * docker/prepare-data.mjs, the script that gets the data volume ready before the server starts in
 * the container. Run here as the container runs it, against small hand-made databases: a template
 * (what the image ships) and a database "on the volume" from an older version of the site.
 */

const SCRIPT = path.resolve('docker/prepare-data.mjs')

/** The schema of the image's template: carts_items as payload-ecommerce 0.6 defines it. */
const TEMPLATE_SCHEMA = `
  CREATE TABLE products (id integer PRIMARY KEY, title text NOT NULL);
  CREATE TABLE carts_items (
    id text PRIMARY KEY,
    product_id integer NOT NULL REFERENCES products(id),
    quantity numeric NOT NULL,
    title text
  );
`
/** The same tables before the upgrade: cart lines have no title yet. */
const OLD_SCHEMA = `
  CREATE TABLE products (id integer PRIMARY KEY, title text NOT NULL);
  CREATE TABLE carts_items (
    id text PRIMARY KEY,
    product_id integer NOT NULL REFERENCES products(id),
    quantity numeric NOT NULL
  );
  INSERT INTO products VALUES (1, 'Speckled mug');
  INSERT INTO carts_items VALUES ('line-1', 1, 2);
`

let dir: string
let dataFile: string

const createDatabase = (file: string, sql: string) => {
  const db = new DatabaseSync(file)
  db.exec(sql)
  db.close()
}

const columnsOf = (table: string): string[] => {
  const db = new DatabaseSync(dataFile, { readOnly: true })
  try {
    return db
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all(table)
      .map((column) => String(column.name))
  } finally {
    db.close()
  }
}

/** Names of the indexes made with CREATE INDEX on a table of the database on the volume. */
const indexesOf = (table: string): string[] => {
  const db = new DatabaseSync(dataFile, { readOnly: true })
  try {
    return db
      .prepare("SELECT name FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name")
      .all(table)
      .map((index) => String(index.name))
  } finally {
    db.close()
  }
}

const prepareData = (env: Record<string, string> = {}) =>
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      PAYLOAD_SECRET: 'a-secret-for-this-test-only',
      SEED_DIR: path.join(dir, 'seed'),
      DATABASE_URL: `file:${dataFile}`,
      MEDIA_DIR: path.join(dir, 'data', 'media'),
      ...env,
    },
  })

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiln-data-'))
  fs.mkdirSync(path.join(dir, 'seed', 'media'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'data'))
  fs.writeFileSync(path.join(dir, 'seed', 'seeded-at'), new Date().toISOString())
  createDatabase(path.join(dir, 'seed', 'kiln.db'), TEMPLATE_SCHEMA)
  dataFile = path.join(dir, 'data', 'kiln.db')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('docker/prepare-data.mjs', () => {
  it('copies the template on a first start and keeps the database afterwards', () => {
    const first = prepareData()
    expect(first.status).toBe(0)
    expect(first.stdout).toContain('first start')
    expect(columnsOf('carts_items')).toContain('title')

    const second = prepareData()
    expect(second.status).toBe(0)
    expect(second.stdout).toContain('Keeping the database')
  })

  it('adds a new optional column to a kept database and keeps its rows', () => {
    createDatabase(dataFile, OLD_SCHEMA)

    const result = prepareData()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('column carts_items.title')
    expect(result.stdout).toContain('Keeping the database')
    expect(columnsOf('carts_items')).toEqual(['id', 'product_id', 'quantity', 'title'])

    const db = new DatabaseSync(dataFile, { readOnly: true })
    expect({ ...db.prepare('SELECT * FROM carts_items').get() }).toEqual({
      id: 'line-1',
      product_id: 1,
      quantity: 2,
      title: null,
    })
    db.close()
  })

  it('adds a new optional column with ON_SCHEMA_CHANGE=ignore too', () => {
    createDatabase(dataFile, OLD_SCHEMA)

    const result = prepareData({ ON_SCHEMA_CHANGE: 'ignore' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('column carts_items.title')
    expect(result.stdout).toContain('Keeping the database')
    expect(result.stdout).not.toContain('starting anyway')
    expect(columnsOf('carts_items')).toEqual(['id', 'product_id', 'quantity', 'title'])
  })

  it('creates a new plain index on a kept database, also on a column it has just added', () => {
    createDatabase(
      path.join(dir, 'seed', 'kiln-next.db'),
      `${TEMPLATE_SCHEMA}
       CREATE INDEX products_title_idx ON products (title);
       CREATE INDEX carts_items_title_quantity_idx ON carts_items (title, quantity);`,
    )
    fs.renameSync(path.join(dir, 'seed', 'kiln-next.db'), path.join(dir, 'seed', 'kiln.db'))
    createDatabase(dataFile, OLD_SCHEMA)

    const result = prepareData()
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('index products_title_idx')
    expect(result.stdout).toContain('index carts_items_title_quantity_idx')
    expect(result.stdout).toContain('Keeping the database')
    expect(indexesOf('products')).toEqual(['products_title_idx'])
    expect(indexesOf('carts_items')).toEqual(['carts_items_title_quantity_idx'])
    // The rows are untouched, and a second start finds nothing left to do.
    const db = new DatabaseSync(dataFile, { readOnly: true })
    expect(db.prepare('SELECT count(*) AS n FROM carts_items').get()?.n).toBe(1)
    db.close()
    const second = prepareData()
    expect(second.stdout).not.toContain('Added to')
    expect(second.stdout).toContain('Keeping the database')
  })

  it('does not create a unique index, which stored rows could violate, and stops', () => {
    createDatabase(
      path.join(dir, 'seed', 'kiln-next.db'),
      `${TEMPLATE_SCHEMA}
       CREATE UNIQUE INDEX products_title_idx ON products (title);`,
    )
    fs.renameSync(path.join(dir, 'seed', 'kiln-next.db'), path.join(dir, 'seed', 'kiln.db'))
    createDatabase(dataFile, OLD_SCHEMA)

    const result = prepareData()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('missing: index products_title_idx')
    expect(result.stderr).toContain('Not starting')
    expect(indexesOf('products')).toEqual([])
  })

  it('does not add what could invalidate stored rows, and stops the container', () => {
    // A required column, a relationship and a new table: none can be added without deciding
    // what the existing rows get.
    createDatabase(
      path.join(dir, 'seed', 'kiln-next.db'),
      `${TEMPLATE_SCHEMA}
       ALTER TABLE carts_items ADD COLUMN note text;
       ALTER TABLE carts_items ADD COLUMN sku text NOT NULL DEFAULT '';
       ALTER TABLE carts_items ADD COLUMN gift_id integer REFERENCES products(id);
       CREATE TABLE coupons (id integer PRIMARY KEY);`,
    )
    fs.renameSync(path.join(dir, 'seed', 'kiln-next.db'), path.join(dir, 'seed', 'kiln.db'))
    createDatabase(dataFile, OLD_SCHEMA)

    const result = prepareData()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('missing: column carts_items.sku')
    expect(result.stdout).toContain('missing: column carts_items.gift_id')
    expect(result.stdout).toContain('missing: table coupons')
    expect(result.stderr).toContain('Not starting')
    // The optional columns were added; the rest is for whoever runs the site to decide.
    expect(columnsOf('carts_items')).toEqual(['id', 'product_id', 'quantity', 'title', 'note'])
  })

  /**
   * The database of the version before, with a relationship table of cart lines that the
   * template no longer has, as payload-mailing 0.14 left `emails_rels` behind.
   */
  const SCHEMA_WITH_UNUSED_TABLE = `
    ${TEMPLATE_SCHEMA}
    CREATE TABLE carts_items_rels (
      id integer PRIMARY KEY,
      parent_id text NOT NULL REFERENCES carts_items(id) ON DELETE CASCADE,
      path text NOT NULL
    );
    CREATE INDEX carts_items_rels_parent_idx ON carts_items_rels (parent_id);
    CREATE INDEX carts_items_rels_path_idx ON carts_items_rels (path);
    INSERT INTO products VALUES (1, 'Speckled mug');
    INSERT INTO carts_items VALUES ('line-1', 1, 2, 'Speckled mug');
  `

  const tablesOfVolume = (): string[] => {
    const db = new DatabaseSync(dataFile, { readOnly: true })
    try {
      return db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all()
        .map((table) => String(table.name))
    } finally {
      db.close()
    }
  }

  it('drops a table that is no longer used and holds no row, and starts', () => {
    createDatabase(dataFile, SCHEMA_WITH_UNUSED_TABLE)

    const result = prepareData()
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('no longer uses and held no row: table carts_items_rels.')
    expect(result.stdout).toContain('Keeping the database')
    expect(tablesOfVolume()).toEqual(['carts_items', 'products'])
    // The indexes went with the table, and the rows of the tables in use are as they were.
    expect(indexesOf('carts_items_rels')).toEqual([])
    const db = new DatabaseSync(dataFile, { readOnly: true })
    expect(db.prepare('SELECT title FROM carts_items').all()).toEqual([{ title: 'Speckled mug' }])
    db.close()

    // The next start has nothing left to do.
    const second = prepareData()
    expect(second.status).toBe(0)
    expect(second.stdout).not.toContain('Dropped')
    expect(second.stdout).toContain('Keeping the database')
  })

  it('keeps a table that is no longer used and has rows, and stops the container', () => {
    createDatabase(
      dataFile,
      `${SCHEMA_WITH_UNUSED_TABLE}
       INSERT INTO carts_items_rels VALUES (1, 'line-1', 'gift');`,
    )

    const result = prepareData()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('no longer used: table carts_items_rels, which has 1 row.')
    // One line for the table, none for each of its indexes.
    expect(result.stdout).not.toContain('carts_items_rels_parent_idx')
    expect(result.stderr).toContain(
      'holds data in tables or columns that this version of the site does not use',
    )
    expect(result.stdout).not.toContain('Dropped')
    expect(tablesOfVolume()).toContain('carts_items_rels')
    const db = new DatabaseSync(dataFile, { readOnly: true })
    expect(db.prepare('SELECT path FROM carts_items_rels').all()).toEqual([{ path: 'gift' }])
    db.close()

    // The operator's choice still decides: `ignore` starts on the database as it is.
    const ignored = prepareData({ ON_SCHEMA_CHANGE: 'ignore' })
    expect(ignored.status).toBe(0)
    expect(tablesOfVolume()).toContain('carts_items_rels')
  })

  it('drops the empty table and still stops for what is missing', () => {
    createDatabase(
      dataFile,
      `${OLD_SCHEMA}
       CREATE TABLE carts_items_rels (id integer PRIMARY KEY, path text NOT NULL);
       CREATE TABLE orders_notes (id integer PRIMARY KEY, note text NOT NULL);
       INSERT INTO orders_notes VALUES (1, 'Leave with the neighbours');`,
    )
    // The template gains a table, which the script cannot add.
    createDatabase(
      path.join(dir, 'seed', 'kiln.db'),
      'CREATE TABLE coupons (id integer PRIMARY KEY, code text NOT NULL);',
    )

    const result = prepareData()
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('held no row: table carts_items_rels.')
    expect(result.stdout).toContain('missing: table coupons')
    expect(result.stdout).toContain('no longer used: table orders_notes, which has 1 row.')
    expect(result.stderr).toContain('would answer 500')
    expect(tablesOfVolume()).toEqual(['carts_items', 'orders_notes', 'products'])
  })

  it('starts with ON_SCHEMA_CHANGE=ignore when differences remain, and lists them', () => {
    createDatabase(
      path.join(dir, 'seed', 'kiln-next.db'),
      `${TEMPLATE_SCHEMA}
       ALTER TABLE carts_items ADD COLUMN sku text NOT NULL DEFAULT '';
       CREATE TABLE coupons (id integer PRIMARY KEY);`,
    )
    fs.renameSync(path.join(dir, 'seed', 'kiln-next.db'), path.join(dir, 'seed', 'kiln.db'))
    createDatabase(dataFile, OLD_SCHEMA)

    const result = prepareData({ ON_SCHEMA_CHANGE: 'ignore' })
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    // The optional column is added and named; what cannot be added is listed and left alone.
    expect(result.stdout).toContain('Added to')
    expect(result.stdout).toContain('column carts_items.title')
    expect(result.stdout).not.toContain('missing: column carts_items.title')
    expect(result.stdout).toContain('missing: column carts_items.sku')
    expect(result.stdout).toContain('missing: table coupons')
    expect(result.stdout).toContain('ON_SCHEMA_CHANGE=ignore: starting anyway')
    expect(columnsOf('carts_items')).toEqual(['id', 'product_id', 'quantity', 'title'])
    // No backup and no reseed: the stored rows are the ones that were there.
    expect(fs.existsSync(path.join(dir, 'data', 'before-reseed'))).toBe(false)
    const db = new DatabaseSync(dataFile, { readOnly: true })
    expect(db.prepare('SELECT count(*) AS n FROM carts_items').get()?.n).toBe(1)
    db.close()
  })

  /**
   * The site settings of the version that still had a `contact` group, with the values its seed
   * wrote, and next to them a column that no version of the site removed on purpose.
   */
  const SETTINGS_TEMPLATE = `
    CREATE TABLE site_settings (id integer PRIMARY KEY, site_name text NOT NULL, tagline text);
  `
  const SETTINGS_WITH_CONTACT = `
    CREATE TABLE site_settings (
      id integer PRIMARY KEY,
      site_name text NOT NULL,
      tagline text,
      contact_email text,
      contact_phone text,
      contact_address text
    );
    CREATE INDEX site_settings_contact_email_idx ON site_settings (contact_email);
    INSERT INTO site_settings VALUES (
      1, 'Kiln & Co.', 'By the sea', 'hello@kiln.test', NULL, 'Botenloodsweg 12'
    );
  `
  const useSettingsTemplate = () => {
    const template = path.join(dir, 'seed', 'kiln.db')
    fs.rmSync(template)
    createDatabase(template, SETTINGS_TEMPLATE)
  }
  const settingsRows = () => {
    const db = new DatabaseSync(dataFile, { readOnly: true })
    try {
      return db.prepare('SELECT * FROM site_settings').all()
    } finally {
      db.close()
    }
  }

  it('drops the contact columns of the site settings with what they hold, and starts', () => {
    useSettingsTemplate()
    createDatabase(dataFile, SETTINGS_WITH_CONTACT)

    const result = prepareData()
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    // The column without a value goes as any empty leftover does.
    expect(result.stdout).toContain('held no value: column site_settings.contact_phone.')
    // The two with a value go as well, and the log keeps what they held.
    expect(result.stdout).toContain(
      'column site_settings.contact_email, which this version of the site removed with what it held: a value in 1 row ("hello@kiln.test").',
    )
    expect(result.stdout).toContain('column site_settings.contact_address,')
    expect(result.stdout).toContain('("Botenloodsweg 12")')
    expect(result.stdout).toContain('Keeping the database')
    expect(columnsOf('site_settings')).toEqual(['id', 'site_name', 'tagline'])
    // The index on a dropped column went first, or SQLite would have refused the column.
    expect(indexesOf('site_settings')).toEqual([])
    expect(settingsRows()).toEqual([{ id: 1, site_name: 'Kiln & Co.', tagline: 'By the sea' }])

    // The next start has nothing left to do.
    const second = prepareData()
    expect(second.status).toBe(0)
    expect(second.stdout).not.toContain('Dropped')
    expect(second.stdout).toContain('Keeping the database')
  })

  it('keeps any other column that is no longer used and has values, and stops the container', () => {
    useSettingsTemplate()
    createDatabase(
      dataFile,
      `${SETTINGS_WITH_CONTACT}
       ALTER TABLE site_settings ADD COLUMN house_rules text;
       ALTER TABLE site_settings ADD COLUMN motto text;
       UPDATE site_settings SET house_rules = 'Aprons on';`,
    )

    const result = prepareData()
    expect(result.status).toBe(1)
    // The empty column and the retired ones are dropped; the one with a value is reported.
    expect(result.stdout).toContain('column site_settings.motto')
    expect(result.stdout).toContain(
      'no longer used: column site_settings.house_rules, which has a value in 1 row.',
    )
    expect(result.stderr).toContain(
      'holds data in tables or columns that this version of the site does not use',
    )
    expect(columnsOf('site_settings')).toEqual(['id', 'site_name', 'tagline', 'house_rules'])
    expect(settingsRows()).toMatchObject([{ house_rules: 'Aprons on' }])

    // The operator's choice still decides: `ignore` starts on the database as it is.
    const ignored = prepareData({ ON_SCHEMA_CHANGE: 'ignore' })
    expect(ignored.status).toBe(0)
    expect(columnsOf('site_settings')).toContain('house_rules')
  })
})
