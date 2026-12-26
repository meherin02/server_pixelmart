/**
 * PixelMart domain data model — six domain collections.
 * Better Auth owns its framework collections (session, account, verification)
 * alongside the `user` collection listed below.
 *
 * 1. user              — accounts, roles, account status, embedded wishlist & coupon history
 * 2. sellerApplications— seller store applications + embedded verification requests
 * 3. categories        — active/inactive product categories
 * 4. products          — digital product listings + private storage key
 * 5. orders            — purchases with embedded line items and payment/transaction fields
 * 6. reviews           — verified purchaser reviews
 *
 * Optional features (wishlist, coupons, seller verification) are embedded to preserve
 * the six-collection design.
 */
export const COLLECTIONS = {
  USERS: "user",
  SELLER_APPLICATIONS: "sellerApplications",
  CATEGORIES: "categories",
  PRODUCTS: "products",
  ORDERS: "orders",
  REVIEWS: "reviews",
} as const;

export type UserRole = "buyer" | "seller" | "admin";
export type AccountStatus = "active" | "blocked";
export type ProductStatus = "pending" | "approved" | "rejected" | "archived";

export interface UserRecord {
  _id: string;
  name: string;
  email: string;
  image?: string | null;
  role: UserRole;
  accountStatus: AccountStatus;
  phone?: string;
  bio?: string;
  wishlist?: string[];
  couponHistory?: Array<{ code: string; usedAt: Date; orderId: string }>;
  createdAt: Date;
  updatedAt: Date;
}

export interface CategoryRecord {
  _id: string;
  name: string;
  slug: string;
  description: string;
  icon: string;
  status: "active" | "inactive";
  sortOrder: number;
  createdAt: Date;
}

export interface ProductRecord {
  _id: string;
  name: string;
  slug: string;
  shortDescription: string;
  description: string;
  category: string;
  categoryId?: string;
  assetType: string;
  software: string[];
  thumbnailUrl: string;
  previewImages: string[];
  sellerId: string;
  sellerName: string;
  price: number;
  discountPrice?: number;
  effectivePrice: number;
  ratingAverage: number;
  reviewCount: number;
  totalSales: number;
  fileType: string;
  fileSize: number;
  tags: string[];
  fileKey: string;
  status: ProductStatus;
  rejectionReason?: string | null;
  version: number;
  lastUpdatedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderItem {
  productId: string;
  productName: string;
  sellerId: string;
  sellerName: string;
  unitAmount: number;
  quantity: number;
  fileKey: string;
  thumbnailUrl: string;
}

export interface OrderRecord {
  _id: string;
  buyerId: string;
  buyerName: string;
  buyerEmail: string;
  items: OrderItem[];
  subtotal: number;
  discountAmount: number;
  totalAmount: number;
  currency: string;
  couponCode?: string;
  paymentStatus: "unpaid" | "paid" | "failed";
  orderStatus: string;
  gateway: "stripe";
  transactionId?: string;
  stripeSessionId?: string;
  validatedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ReviewRecord {
  _id: string;
  productId: string;
  productName: string;
  sellerId: string;
  buyerId: string;
  buyerName: string;
  rating: number;
  comment: string;
  status: "visible" | "removed";
  moderationReason?: string;
  moderatedBy?: string;
  moderatedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
