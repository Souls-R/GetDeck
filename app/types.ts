export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  conf: number;
}

export interface Match {
  id: number;
  name: string;
  distance: number;
  cardType: string;
  dbHash: string;
}

export interface RecognizedCard {
  box: Box;
  index: number;
  matches: Match[];
  selectedMatchIndex: number;
  hashStandard: string;
  hashPendulum: string;
  isEdited?: boolean;
  /** Original top-1 Konami CID from local pHash recognition (used only to detect manual misrecognition fixes). */
  initialCid?: number;
  /** How the user manually corrected a misrecognized slot before exporting. */
  correctionVia?: 'alt' | 'replace';
}

export interface CardHashEntry {
  id: number;
  name: string;
  phash: string;
  card_type: string;
}

export interface CardInfo {
  // Absent on legacy records fetched with all three languages.
  loadedLangs?: ('zh' | 'ja' | 'en')[];
  konami_id?: number;
  password: number;
  card_type: string;
  property?: string;
  monster_type_line?: string;
  attribute?: string;
  level?: number;
  rank?: number;
  atk?: number;
  def?: number;
  link_arrows?: string[];
  pendulum_scale?: number;
  name: { zh: string; ja?: string; en?: string };
  text: { zh?: string; ja?: string; en?: string };
  pendulum_effect?: { zh?: string; ja?: string; en?: string };
}
