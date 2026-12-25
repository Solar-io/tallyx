import XCTest
import TallyxCore
@testable import Tallyx

/// Unit tests for the UX-001 "new task inherits the active list's context" logic.
///
/// Two pure surfaces are covered:
///  - `resolveDefaultCategory(...)` — the "apply once, never stomp a user choice" resolver.
///  - `QuickAddContext` — the truth table that derives the QuickAdd defaults from
///    `MainTabView`'s navigation state.
final class QuickAddDefaultsTests: XCTestCase {

    // MARK: - resolveDefaultCategory

    private func category(_ id: String, _ name: String) -> CategoryEntity {
        CategoryEntity(id: id, name: name)
    }

    func testResolveReturnsMatchingCategoryWhenNoSelection() {
        let cats = [category("a", "Work"), category("b", "Home")]
        let result = resolveDefaultCategory(currentSelection: nil, defaultId: "b", categories: cats)
        XCTAssertEqual(result?.id, "b")
    }

    func testResolveNeverStompsExistingSelection() {
        let cats = [category("a", "Work"), category("b", "Home")]
        let current = cats[0] // user already picked "Work"
        let result = resolveDefaultCategory(currentSelection: current, defaultId: "b", categories: cats)
        XCTAssertEqual(result?.id, "a", "An existing user selection must never be overwritten by the default")
    }

    func testResolveReturnsNilWhenDefaultIdIsNil() {
        let cats = [category("a", "Work")]
        let result = resolveDefaultCategory(currentSelection: nil, defaultId: nil, categories: cats)
        XCTAssertNil(result)
    }

    func testResolveReturnsNilWhenDefaultIdNotFound() {
        let cats = [category("a", "Work"), category("b", "Home")]
        let result = resolveDefaultCategory(currentSelection: nil, defaultId: "zzz", categories: cats)
        XCTAssertNil(result, "An unmatched default id must resolve to nil, not crash")
    }

    func testResolveReturnsNilWithEmptyCategories() {
        let result = resolveDefaultCategory(currentSelection: nil, defaultId: "a", categories: [])
        XCTAssertNil(result)
    }

    // MARK: - QuickAddContext.activeListCategoryId

    // Tab raw values: today=0, tasks=1, browse=2, search=3.

    func testActiveCategoryOnBrowseCategory() {
        let id = QuickAddContext.activeListCategoryId(
            selectedTab: 2, showImportant: false, showReminders: false, showSettings: false,
            selectedListId: "cat-1")
        XCTAssertEqual(id, "cat-1")
    }

    func testActiveCategoryNilWhenBrowseImportant() {
        let id = QuickAddContext.activeListCategoryId(
            selectedTab: 2, showImportant: true, showReminders: false, showSettings: false,
            selectedListId: "cat-1")
        XCTAssertNil(id, "Browse → Important is not a category surface")
    }

    func testActiveCategoryNilWhenBrowseReminders() {
        let id = QuickAddContext.activeListCategoryId(
            selectedTab: 2, showImportant: false, showReminders: true, showSettings: false,
            selectedListId: "cat-1")
        XCTAssertNil(id)
    }

    func testActiveCategoryNilWhenBrowseSettings() {
        let id = QuickAddContext.activeListCategoryId(
            selectedTab: 2, showImportant: false, showReminders: false, showSettings: true,
            selectedListId: "cat-1")
        XCTAssertNil(id)
    }

    func testActiveCategoryNilOnTodayTab() {
        let id = QuickAddContext.activeListCategoryId(
            selectedTab: 0, showImportant: false, showReminders: false, showSettings: false,
            selectedListId: "cat-1")
        XCTAssertNil(id, "Only the Browse tab exposes an active category")
    }

    func testActiveCategoryNilOnTasksTab() {
        let id = QuickAddContext.activeListCategoryId(
            selectedTab: 1, showImportant: false, showReminders: false, showSettings: false,
            selectedListId: "cat-1")
        XCTAssertNil(id)
    }

    func testActiveCategoryNilWhenNoListSelected() {
        let id = QuickAddContext.activeListCategoryId(
            selectedTab: 2, showImportant: false, showReminders: false, showSettings: false,
            selectedListId: nil)
        XCTAssertNil(id)
    }

    // MARK: - QuickAddContext.activeImportantDefault

    func testImportantTrueOnBrowseImportant() {
        XCTAssertTrue(QuickAddContext.activeImportantDefault(
            selectedTab: 2, showImportant: true, selectedFilter: "scheduled"))
    }

    func testImportantTrueOnTasksImportantFilter() {
        XCTAssertTrue(QuickAddContext.activeImportantDefault(
            selectedTab: 1, showImportant: false, selectedFilter: "important"))
    }

    func testImportantFalseOnTasksScheduledFilter() {
        XCTAssertFalse(QuickAddContext.activeImportantDefault(
            selectedTab: 1, showImportant: false, selectedFilter: "scheduled"))
    }

    func testImportantFalseOnTodayTab() {
        XCTAssertFalse(QuickAddContext.activeImportantDefault(
            selectedTab: 0, showImportant: false, selectedFilter: "important"))
    }

    func testImportantFalseOnBrowseCategory() {
        XCTAssertFalse(QuickAddContext.activeImportantDefault(
            selectedTab: 2, showImportant: false, selectedFilter: "scheduled"))
    }
}
