export interface Payment {
    /** Epoch ms when the payment was recorded. Used as sort key. */
    id: number;
    /**
     * Cryptographic random suffix appended when the payment is written.
     * Prevents `arrayUnion` deep-equality collisions when two payments
     * with identical id/amount/date/method are added in the same millisecond.
     * Optional for backward compatibility with pre-Feb-2026 payments.
     */
    uid?: string;
    amount: number;
    date: string;
    method: string;
    /** True when a Cloud Function recorded it after confirming with the payment provider. */
    verified?: boolean;
}

export interface Tenant {
    id: string;
    ownerId: string; // <--- Linked to Firebase Auth UID
    propertyId?: string; // <--- NEW (Multi-property support)
    name: string;
    email: string; // Used for Tenant Login
    propertyPhotoUrl?: string; // <--- NEW
    unit: string;
    phone?: string;
    leaseUrl?: string; // Link to PDF in Firebase Storage
    leaseSignature?: string; // Base64 data URL of tenant signature
    leaseSignedAt?: string; // ISO timestamp of when lease was signed
    monthlyRent: number;
    balance: number;  // Positive means they owe money, 0 means paid up, negative means credit
    payments: Payment[];  // A list of past payments

    // Short-Term Rental Fields
    type?: 'long-term' | 'short-term';
    dailyRate?: number;
    status?: 'occupied' | 'vacant' | 'cleaning';
}

export interface RentalApplication {
    id: string;
    ownerId: string;
    propertyId?: string;
    listingId?: string;
    name: string;
    email: string;
    phone: string;
    income: number;
    desiredUnit: string;
    status: 'pending' | 'approved' | 'rejected';
}

export interface Expense {
    id: string;
    ownerId: string;
    propertyId?: string; // <--- NEW
    amount: number;
    description: string;
    category: 'Maintenance' | 'Utilities' | 'Taxes' | 'Other';
    /** Display string (locale-formatted). Do not parse — use `createdAt`. */
    date: string;
    /** Epoch ms. Optional for records created before Dec 2026. */
    createdAt?: number;
}

export interface RepairRequest {
    id: string;
    ownerId: string;
    propertyId?: string; // <--- NEW
    tenantId: string;
    tenantName: string;
    unit: string;
    issue: string;
    priority: 'Low' | 'Medium' | 'High';
    status: 'Open' | 'Resolved';
    /** Display string (locale-formatted). Do not parse — use `createdAt`. */
    dateReported: string;
    /** Epoch ms. Optional for records created before Dec 2026. */
    createdAt?: number;
}

export interface Listing {
    id: string;
    ownerId: string; // Landlord who owns it
    propertyId?: string; // <--- NEW
    title: string;
    description: string;
    unit: string;
    rent: number;
    photoUrl?: string;
    available: boolean;
    dateAdded: string;
}

export interface TenantBillingSnapshot {
    tenantId: string;
    rentAdded: number;
}

export interface BillingHistoryEntry {
    id: string;
    billingMonth: string;        // "YYYY-MM"
    ownerId: string;             // required — one history doc per landlord per month
    date: string;                // ISO string
    tenantsCharged: number;
    totalRentAdded: number;
    triggeredBy: 'auto' | 'manual';
    /**
     * Per-tenant breakdown of who was charged how much. Used by
     * `handleUndoBilling` to reverse exactly the deltas that were applied,
     * regardless of subsequent rent changes or new tenants.
     * Optional for backward compatibility with pre-Feb-2026 records.
     */
    tenantSnapshots?: TenantBillingSnapshot[];
}

// ─── Role-Based User Profiles ────────────────────────────────────────────────

export type UserRole = 'tenant' | 'landlord' | 'admin';

/** Base profile stored in the `users` Firestore collection, linked to Firebase Auth. */
export interface UserProfile {
    uid: string;          // Firebase Auth UID
    email: string;
    displayName: string;
    phone?: string;
    role: UserRole;
    createdAt: string;
    updatedAt: string;
}

/** A confirmed resident who has an active lease. */
export interface TenantProfile extends UserProfile {
    role: 'tenant';
    landlordId: string;       // UID of their landlord
    unitId: string;           // Reference to a Unit document
    monthlyRent: number;
    balance: number;
    leaseUrl?: string;
    propertyPhotoUrl?: string;
    type?: 'long-term' | 'short-term';
    dailyRate?: number;
    status?: 'occupied' | 'vacant' | 'cleaning';
}

/** A prospective applicant who has not yet been approved as a tenant. */
export interface RenterProfile {
    id: string;
    name: string;
    email: string;
    phone: string;
    income: number;
    desiredUnit: string;
    status: 'pending' | 'approved' | 'rejected';
    appliedAt: string;
    landlordId: string;       // Which landlord they applied to
}

/** Platform-level administrator with configurable permissions. */
export interface AdminProfile extends UserProfile {
    role: 'admin';
    permissions: string[];    // e.g. ['manage_users', 'view_analytics', 'manage_properties']
}

// ─── Property / Apartment Complex Schema ──────────────────────────────────────

/** An apartment complex or building containing multiple units. */
export interface Property {
    id: string;
    ownerId: string;          // Landlord UID
    name: string;             // e.g., "Sunset Apartments", "Downtown Lofts"
    address: string;
    image?: string;
    description?: string;
    amenities?: string[];     // e.g. ["Pool", "Gym", "Parking"]
}

// ─── Unit Schema ─────────────────────────────────────────────────────────────

/** A physical rental unit within a property. */
export interface Unit {
    id: string;
    propertyId: string;       // Link to Property
    ownerId: string;          // Landlord UID
    name: string;             // e.g. "Unit A", "Suite 201"
    beds: number;             // Number of bedrooms (1, 2, 3…)
    baths: number;            // Number of bathrooms (1, 2…)
    sqft?: number;            // Square footage
    monthlyRent: number;
    dailyRate?: number;       // For short-term rentals
    type: 'long-term' | 'short-term';
    status: 'occupied' | 'vacant' | 'cleaning';
    tenantId?: string;        // Currently assigned tenant
    photoUrl?: string;
    description?: string;
}