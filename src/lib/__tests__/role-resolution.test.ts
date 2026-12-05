import { describe, expect, it } from "vitest";
import {
  canRunClinicOnboarding,
  extractActiveRbacRoleNames,
  isActiveCorePlatformAdmin,
  isAppOwnerRoleName,
  isCorePlatformAdmin,
  isValidPlatformAdminRole,
  PLATFORM_ADMIN_ROLES,
  resolveEffectiveProfileRole,
} from "../role-resolution";

describe("role-resolution", () => {
  describe("isAppOwnerRoleName", () => {
    it("matches app_owner variants case- and separator-insensitively", () => {
      expect(isAppOwnerRoleName("app_owner")).toBe(true);
      expect(isAppOwnerRoleName("App Owner")).toBe(true);
      expect(isAppOwnerRoleName("app-owner")).toBe(true);
      expect(isAppOwnerRoleName("  APP_OWNER ")).toBe(true);
    });

    it("does not match clinic roles or empty values", () => {
      expect(isAppOwnerRoleName("owner")).toBe(false);
      expect(isAppOwnerRoleName("super_admin")).toBe(false);
      expect(isAppOwnerRoleName("Super Admin")).toBe(false);
      expect(isAppOwnerRoleName("admin")).toBe(false);
      expect(isAppOwnerRoleName("")).toBe(false);
      expect(isAppOwnerRoleName(null)).toBe(false);
      expect(isAppOwnerRoleName(undefined)).toBe(false);
    });
  });

  describe("extractActiveRbacRoleNames", () => {
    it("extracts only active, non-deleted role names", () => {
      const names = extractActiveRbacRoleNames([
        {
          is_active: true,
          deleted_at: null,
          roles: { name: "app_owner", is_active: true, deleted_at: null },
        },
        {
          is_active: false,
          deleted_at: null,
          roles: { name: "Doctor", is_active: true, deleted_at: null },
        },
        {
          is_active: true,
          deleted_at: new Date(),
          roles: { name: "Admin", is_active: true, deleted_at: null },
        },
        {
          is_active: true,
          deleted_at: null,
          roles: { name: "InactiveRole", is_active: false, deleted_at: null },
        },
        {
          is_active: true,
          deleted_at: null,
          roles: { name: "DeletedRole", is_active: true, deleted_at: new Date() },
        },
      ]);

      expect(names).toEqual(["app_owner"]);
    });

    it("handles missing or empty arrays safely", () => {
      expect(extractActiveRbacRoleNames(undefined)).toEqual([]);
      expect(extractActiveRbacRoleNames(null)).toEqual([]);
      expect(extractActiveRbacRoleNames([])).toEqual([]);
    });
  });

  describe("resolveEffectiveProfileRole", () => {
    it("returns app_owner when profile.role is app_owner", () => {
      expect(resolveEffectiveProfileRole("app_owner", [])).toBe("app_owner");
    });

    it("falls back to active RBAC user_roles when profile.role is owner or unset", () => {
      expect(resolveEffectiveProfileRole("owner", ["App Owner"])).toBe(
        "app_owner",
      );
      expect(resolveEffectiveProfileRole(null, ["app_owner"])).toBe(
        "app_owner",
      );
    });

    it("keeps non-app-owner profile role when RBAC roles contain only clinic roles", () => {
      expect(resolveEffectiveProfileRole("doctor", ["Doctor", "Super Admin"])).toBe(
        "doctor",
      );
      expect(resolveEffectiveProfileRole("super_admin", ["Super Admin"])).toBe(
        "super_admin",
      );
      expect(resolveEffectiveProfileRole(null, [])).toBe("");
    });

    it("suppresses legacy app_owner elevation when allowLegacyAppOwner is false", () => {
      expect(
        resolveEffectiveProfileRole("app_owner", ["app_owner"], {
          allowLegacyAppOwner: false,
        }),
      ).toBe("");
      expect(
        resolveEffectiveProfileRole("owner", ["App Owner"], {
          allowLegacyAppOwner: false,
        }),
      ).toBe("owner");
      expect(
        resolveEffectiveProfileRole("doctor", [], {
          allowLegacyAppOwner: false,
        }),
      ).toBe("doctor");
    });
  });

  describe("clinic_core platform admin helpers", () => {
    it("recognizes all PlatformAdminRole enum values", () => {
      for (const role of PLATFORM_ADMIN_ROLES) {
        expect(isValidPlatformAdminRole(role)).toBe(true);
      }
      expect(isValidPlatformAdminRole("owner")).toBe(false);
      expect(isValidPlatformAdminRole("app_owner")).toBe(false);
      expect(isValidPlatformAdminRole(null)).toBe(false);
      expect(isValidPlatformAdminRole(undefined)).toBe(false);
      expect(isValidPlatformAdminRole("")).toBe(false);
    });

    it("requires both is_platform_admin === true and a valid platform_role", () => {
      for (const role of PLATFORM_ADMIN_ROLES) {
        expect(
          isCorePlatformAdmin({ is_platform_admin: true, platform_role: role }),
        ).toBe(true);
      }
      expect(
        isCorePlatformAdmin({ is_platform_admin: true, platform_role: null }),
      ).toBe(false);
      expect(
        isCorePlatformAdmin({
          is_platform_admin: true,
          platform_role: "unknown_role",
        }),
      ).toBe(false);
      expect(
        isCorePlatformAdmin({
          is_platform_admin: false,
          platform_role: "platform_owner",
        }),
      ).toBe(false);
      expect(isCorePlatformAdmin(null)).toBe(false);
    });

    it("requires status === active for isActiveCorePlatformAdmin", () => {
      expect(
        isActiveCorePlatformAdmin({
          is_platform_admin: true,
          platform_role: "platform_owner",
          status: "active",
        }),
      ).toBe(true);
      expect(
        isActiveCorePlatformAdmin({
          is_platform_admin: true,
          platform_role: "platform_owner",
          status: "inactive",
        }),
      ).toBe(false);
      expect(
        isActiveCorePlatformAdmin({
          is_platform_admin: true,
          platform_role: "platform_owner",
          status: "blocked",
        }),
      ).toBe(false);
    });
  });

  describe("canRunClinicOnboarding", () => {
    it("allows only owners and unassigned profiles", () => {
      expect(canRunClinicOnboarding("owner")).toBe(true);
      expect(canRunClinicOnboarding(null)).toBe(true);
      expect(canRunClinicOnboarding(undefined)).toBe(true);
      expect(canRunClinicOnboarding("")).toBe(true);
    });

    it("blocks app_owner and all non-owner clinic roles", () => {
      for (const role of [
        "app_owner",
        "super_admin",
        "admin",
        "doctor",
        "staff",
        "receptionist",
        "pharmacist",
        "patient",
      ]) {
        expect(canRunClinicOnboarding(role)).toBe(false);
      }
    });
  });
});
