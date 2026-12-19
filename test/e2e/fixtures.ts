/**
 * The library the fake Zotero serves: a few well-known papers that the notes in test/e2e/vault
 * cite, a group library, two highlights, and a block of generated items that gives the picker a
 * realistically large library to index and search.
 */

export interface Creator {
  family: string;
  given: string;
}

export interface FixtureItem {
  key: string;
  /** null for the personal library */
  groupId: string | null;
  itemType: string;
  version: number;
  dateAdded: string;
  dateModified: string;
  parentItem?: string;
  csl?: Record<string, unknown>;
  /** Annotation fields, as Zotero's include=data gives them */
  annotation?: {
    annotationType: "highlight" | "image";
    annotationText: string;
    annotationComment: string;
    annotationPageLabel: string;
    annotationPosition: string;
  };
}

export const GROUP = { id: "4711", name: "Lab group" };

interface Paper {
  key: string;
  authors: Creator[];
  title: string;
  journal: string;
  year: number;
  volume?: string;
  page?: string;
  doi?: string;
  type?: string;
}

/** Cited by the vault's notes; keys are what the notes link to. */
export const PAPERS: Paper[] = [
  {
    key: "WATSON53",
    authors: [{ family: "Watson", given: "J. D." }, { family: "Crick", given: "F. H. C." }],
    title: "Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid",
    journal: "Nature",
    year: 1953,
    volume: "171",
    page: "737-738",
    doi: "10.1038/171737a0",
  },
  {
    key: "SHANNON4",
    authors: [{ family: "Shannon", given: "C. E." }],
    title: "A Mathematical Theory of Communication",
    journal: "Bell System Technical Journal",
    year: 1948,
    volume: "27",
    page: "379-423",
    doi: "10.1002/j.1538-7305.1948.tb01338.x",
  },
  {
    key: "JUMPER21",
    authors: [{ family: "Jumper", given: "John" }, { family: "Evans", given: "Richard" }, { family: "Pritzel", given: "Alexander" }],
    title: "Highly accurate protein structure prediction with AlphaFold",
    journal: "Nature",
    year: 2021,
    volume: "596",
    page: "583-589",
    doi: "10.1038/s41586-021-03819-2",
  },
  {
    key: "LOWRY051",
    authors: [{ family: "Lowry", given: "Oliver H." }, { family: "Rosebrough", given: "Nira J." }],
    title: "Protein measurement with the Folin phenol reagent",
    journal: "Journal of Biological Chemistry",
    year: 1951,
    volume: "193",
    page: "265-275",
  },
  {
    key: "LAEMMLI7",
    authors: [{ family: "Laemmli", given: "U. K." }],
    title: "Cleavage of Structural Proteins during the Assembly of the Head of Bacteriophage T4",
    journal: "Nature",
    year: 1970,
    volume: "227",
    page: "680-685",
    doi: "10.1038/227680a0",
  },
];

export const GROUP_PAPERS: Paper[] = [
  {
    key: "VASWANI7",
    authors: [{ family: "Vaswani", given: "Ashish" }, { family: "Shazeer", given: "Noam" }],
    title: "Attention is All you Need",
    journal: "Advances in Neural Information Processing Systems",
    year: 2017,
    volume: "30",
    type: "paper-conference",
  },
];

/** Jumper 2021's PDF and two highlights on it. */
export const ATTACHMENT_KEY = "JUMPDF21";
export const HIGHLIGHTS = [
  { key: "HLFOLD01", text: "AlphaFold greatly improves the accuracy of structure prediction", comment: "Key claim", page: "583" },
  { key: "HLFOLD02", text: "the Evoformer block exchanges information within the MSA", comment: "", page: "585" },
];

const WORDS = (
  "protein structure signalling immune response cell membrane receptor kinase pathway genome " +
  "sequencing transcription regulation neuron synapse plasticity memory learning model network " +
  "inference bayesian dynamics enzyme catalysis metabolism lipid bilayer channel transport"
).split(" ");
const SURNAMES = "Smith Garcia Chen Müller Okafor Tanaka Rossi Novak Kim Haddad Silva Ivanova".split(" ");

/** A stable pseudo-random sequence, so the library is the same on every run. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function key(prefix: string, n: number): string {
  return `${prefix}${n.toString(36).toUpperCase().padStart(8 - prefix.length, "0")}`;
}

/** Generated items for the picker. Their keys start with GEN, so notes never cite them by accident. */
function generated(count: number): Paper[] {
  const r = rng(42);
  const pick = <T>(list: T[]) => list[Math.floor(r() * list.length)];
  const out: Paper[] = [];
  for (let i = 0; i < count; i++) {
    const words = Array.from({ length: 6 }, () => pick(WORDS));
    out.push({
      key: key("GEN", i),
      authors: [{ family: pick(SURNAMES), given: "A." }, { family: pick(SURNAMES), given: "B." }],
      title: `${words[0][0].toUpperCase()}${words.join(" ").slice(1)} (synthetic ${i})`,
      journal: pick(["Cell", "Science", "Nature Immunology", "PLOS Biology", "eLife"]),
      year: 1990 + Math.floor(r() * 35),
      volume: String(1 + Math.floor(r() * 300)),
      page: `${1 + Math.floor(r() * 900)}-${1000 + Math.floor(r() * 900)}`,
      doi: `10.5555/synthetic.${i}`,
    });
  }
  return out;
}

/** How many generated items the personal library holds; enough for the picker's paging (1,000 per page) to matter. */
export const GENERATED_COUNT = 3000;

function cslFor(p: Paper): Record<string, unknown> {
  return {
    id: p.key,
    type: p.type ?? "article-journal",
    title: p.title,
    "container-title": p.journal,
    author: p.authors,
    issued: { "date-parts": [[p.year]] },
    ...(p.volume ? { volume: p.volume } : {}),
    ...(p.page ? { page: p.page } : {}),
    ...(p.doi ? { DOI: p.doi } : {}),
  };
}

function date(n: number): string {
  return new Date(Date.UTC(2020, 0, 1) + n * 3600_000).toISOString().replace(/\.\d+Z$/, "Z");
}

export function buildLibrary(): FixtureItem[] {
  const items: FixtureItem[] = [];
  let n = 0;
  const paper = (p: Paper, groupId: string | null) => {
    n++;
    items.push({
      key: p.key,
      groupId,
      itemType: p.type === "paper-conference" ? "conferencePaper" : "journalArticle",
      version: n,
      dateAdded: date(n),
      dateModified: date(n),
      csl: cslFor(p),
    });
  };
  PAPERS.forEach((p) => paper(p, null));
  GROUP_PAPERS.forEach((p) => paper(p, GROUP.id));
  generated(GENERATED_COUNT).forEach((p) => paper(p, null));
  // A standalone note: listed by items/top but never shown in the picker.
  items.push({ key: "NOTE0001", groupId: null, itemType: "note", version: ++n, dateAdded: date(n), dateModified: date(n) });
  items.push({
    key: ATTACHMENT_KEY,
    groupId: null,
    itemType: "attachment",
    parentItem: "JUMPER21",
    version: ++n,
    dateAdded: date(n),
    dateModified: date(n),
  });
  for (const h of HIGHLIGHTS) {
    items.push({
      key: h.key,
      groupId: null,
      itemType: "annotation",
      parentItem: ATTACHMENT_KEY,
      version: ++n,
      dateAdded: date(n),
      dateModified: date(n),
      annotation: {
        annotationType: "highlight",
        annotationText: h.text,
        annotationComment: h.comment,
        annotationPageLabel: h.page,
        annotationPosition: JSON.stringify({ pageIndex: Number(h.page) - 583, rects: [[50, 50, 300, 70]] }),
      },
    });
  }
  return items;
}
