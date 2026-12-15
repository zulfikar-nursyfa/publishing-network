<?php
// Standalone connector smoke test. Run with php tests/featured-image-position.php.
define( 'ABSPATH', __DIR__ . '/' );
$hooks = array();
$meta  = array();

function add_filter( $name, $callback, $priority = 10, $args = 1 ) {
	global $hooks;
	$hooks[ $name ][] = $callback;
}
function add_action( ...$args ) {
	add_filter( ...$args );
}
function wp_parse_url( $url, $component ) {
	return 'dash.example';
}
function register_post_meta( $type, $name, $options ) {
	global $meta;
	$meta[ $name ] = $options;
}
function wp_embed_register_handler( ...$args ) {}
function get_post_meta( $id, $key, $single ) {
	global $positions;
	return PN_POSITION_META === $key ? ( $positions[ $id ] ?? '' ) : '';
}
function get_post_thumbnail_id( $id ) {
	return 81;
}
function wp_get_registered_image_subsizes() {
	return array( 'card' => array( 'crop' => true ), 'large' => array( 'crop' => false ) );
}
function check_position( $ok, $message ) {
	if ( ! $ok ) {
		throw new RuntimeException( $message );
	}
}

require __DIR__ . '/../wordpress/plugins/publishing-network/publishing-network.php';
$hooks['init'][0]();
$sanitize = $meta[ PN_POSITION_META ]['sanitize_callback'];
foreach ( array( '', '1:101,20', '1:-1,50', '1:20,30;display:none', '1:0,10' . "\n", array() ) as $bad ) {
	check_position( '' === $sanitize( $bad ), 'Invalid position' );
}
$positions = array( 1 => $sanitize( '81:0,100' ), 2 => '81:25,40', 3 => '82:25,40', 4 => '81:99,99;opacity:0' );
$size      = $hooks['post_thumbnail_size'][0];
$begin     = $hooks['begin_fetch_post_thumbnail_html'][0];
$end       = $hooks['end_fetch_post_thumbnail_html'][0];
$render    = $hooks['wp_get_attachment_image_attributes'][0];
$image     = (object) array( 'ID' => 81 );
$attr      = array( 'style' => 'width:100%;', 'alt' => 'An image' );

check_position( 'full' === $size( 'card', 1 ), 'Hard crop lost pixels' );
check_position( 'large' === $size( 'large', 1 ), 'Uncropped source changed' );
check_position( 'card' === $size( 'card', 3 ), 'Stale position changed a new image' );
$begin( 1, 81 );
check_position( $attr === $render( $attr, (object) array( 'ID' => 82 ) ), 'Unrelated attachment' );
$begin( 2, 81 );
check_position( 'width:100%;object-position:25% 40%;' === $render( $attr, $image )['style'], 'Nested thumbnail' );
$end();
check_position( 'width:100%;object-position:0% 100%;' === $render( $attr, $image )['style'], 'Outer image' );
$end();
check_position( $attr === $render( $attr, $image ), 'Inline image inherited the position' );
foreach ( array( 3, 4, 5 ) as $post_id ) {
	$begin( $post_id, 81 );
	check_position( $attr === $render( $attr, $image ), 'Invalid, stale or missing position' );
	$end();
}
echo "Featured image connector checks passed.\n";
