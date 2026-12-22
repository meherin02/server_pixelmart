export type ProductStatus = "pending" | "approved" | "rejected" | "archived";

export interface ProductRecord {
  _id: string;
  name: string;
  slug: string;
  shortDescription: string;
  description: string;
  category: string;
  thumbnailUrl: string;
  sellerId: string;
  sellerName: string;
  price: number;
  discountPrice?: number;
  ratingAverage: number;
  totalSales: number;
  fileType: string;
  tags: string[];
  status: ProductStatus;
  createdAt: Date;
}

export interface ProductQuery {
  q?: string;
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  fileType?: string;
  sort: "newest" | "price-asc" | "price-desc" | "best-selling";
  page: number;
  limit: number;
}

