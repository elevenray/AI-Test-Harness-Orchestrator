# Add an item to the pantry

**As a** person who cooks at home
**I want** to add an item to my pantry with a quantity and an optional expiry date
**So that** I can see what I have before I go shopping

## Context

The pantry page shows a list of everything currently in the pantry, and a form
above it for adding a new item. The list starts empty for a new user.

## Acceptance criteria

1. Entering an item name and a quantity, then submitting the form, adds that
   item to the pantry list. The list shows the item name.
2. Submitting the form with a blank item name is rejected. The user is shown an
   error telling them the name is required, and nothing is added to the list.
3. An item whose expiry date has already passed is shown as expired in the list.
4. Quantity must be at least 1. Submitting a quantity below 1 is rejected with
   an error.

## Out of scope

- Editing or removing an item once added
- Persistence across page reloads
- Barcode scanning
