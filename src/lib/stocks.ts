export interface StockMeta {
  id: string;        // Verified CoinGecko coin ID
  symbol: string;    // On-chain xStocks ticker
  ticker: string;    // Short alias (SPY, NVDA, AAPL...)
  company: string;   // Everyday company name
  sector: string;
  mint: string;      // Verified Solana Mainnet SPL mint
  decimals: number;  // 8 decimals for xStocks
  logoUrl: string;   // Official CoinGecko CDN logo
}

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";

export const SOLANA_STOCKS: StockMeta[] = [
  {
    id: "nvidia-xstock",
    symbol: "NVDAx",
    ticker: "NVDA",
    company: "NVIDIA",
    sector: "AI & Semiconductors",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/55633/large/Ticker_NVDA__Company_Name_NVIDIA_Corp__size_200x200_2x.png?1746862704",
  },
  {
    id: "sp500-xstock",
    symbol: "SPYx",
    ticker: "SPY",
    company: "S&P 500 Index",
    sector: "Broad U.S. Market ETF",
    mint: "XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/66695/large/Ticker_SPX__Company_Name_SP500__size_200x200_2x.png?1750266819",
  },
  {
    id: "apple-xstock",
    symbol: "AAPLx",
    ticker: "AAPL",
    company: "Apple",
    sector: "Consumer Technology",
    mint: "XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/55586/large/Ticker_AAPL__Company_Name_Apple_Inc.__size_200x200_2x.png?1746807196",
  },
  {
    id: "tesla-xstock",
    symbol: "TSLAx",
    ticker: "TSLA",
    company: "Tesla",
    sector: "EVs & Energy",
    mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/55638/large/Ticker_TSLA__Company_Name_Tesla_Inc.__size_200x200_2x.png?1746863299",
  },
  {
    id: "microsoft-xstock",
    symbol: "MSFTx",
    ticker: "MSFT",
    company: "Microsoft",
    sector: "Enterprise & Cloud AI",
    mint: "XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/55630/large/Ticker_MSFT__Company_Name_Microsoft_Inc.__size_200x200_2x.png?1746862508",
  },
  {
    id: "amazon-xstock",
    symbol: "AMZNx",
    ticker: "AMZN",
    company: "Amazon",
    sector: "E-Commerce & AWS",
    mint: "Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/55590/large/Ticker_AMZN__Company_Name_Amazon.com_Inc.__size_200x200_2x.png?1746809003",
  },
  {
    id: "alphabet-xstock",
    symbol: "GOOGLx",
    ticker: "GOOGL",
    company: "Alphabet (Google)",
    sector: "Search & Cloud AI",
    mint: "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/55610/large/Ticker_GOOG__Company_Name_Alphabet_Inc.__size_200x200_2x.png?1746858803",
  },
  {
    id: "meta-xstock",
    symbol: "METAx",
    ticker: "META",
    company: "Meta",
    sector: "Social & AI Infrastructure",
    mint: "Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu",
    decimals: 8,
    logoUrl: "https://coin-images.coingecko.com/coins/images/55628/large/Ticker_META__Company_Name_Meta_Platforms_Inc.__size_200x200_2x.png?1746862467",
  },
];

export function findStock(query: string): StockMeta | undefined {
  const q = query.trim().toLowerCase();
  return SOLANA_STOCKS.find(
    (s) =>
      s.symbol.toLowerCase() === q ||
      s.ticker.toLowerCase() === q ||
      s.id.toLowerCase() === q ||
      s.company.toLowerCase().includes(q)
  );
}
